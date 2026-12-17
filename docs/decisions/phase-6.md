# Phase 6: containers and Kubernetes

## What was built

- A multi-stage `Dockerfile` for the six services (one file, `--build-arg SERVICE=<name>`), one for `apps/api` and one for `apps/web` (Next.js standalone output). Each has a `.dockerignore`. `scripts/k8s/build-images.sh <version>` builds all eight.
- One Helm chart, `deploy/helm/openrole`, that renders every workload from a `workloads:` map in `values.yaml` (Deployment, Service, optional HPA, shared ConfigMap and Secret). Adding a service is a few lines of values, not a new chart.
- A kind cluster (`deploy/kind/cluster.yaml`, one control-plane node that also runs the pods), metrics-server (`deploy/kind/metrics-server.yaml`, upstream v0.8.0 plus `--kubelet-insecure-tls`, which kind needs), and `scripts/k8s/up.sh` / `down.sh`.
- `/healthz` and `/readyz` on every service, graceful shutdown, a startup preflight (see below), and `/health/ready` on the API and `/api/health` on web.

Order of work: health contract first, then Dockerfiles, then the chart values and templates, then the cluster, then measurements.

## Decisions

**Images.** `node:22-alpine`, three stages (production dependencies, build with dev dependencies, runtime), `USER node` (uid 1000), `NODE_ENV=production`. Dev dependencies (TypeScript, `@types/*` packages that I own) are not in the final image. `@types/node` is still present in the services image because it is a transitive production dependency of `protobufjs`; I did not prune it. The service image copies only `dist/shared`, `dist/<service>` and the contracts, so each of the six images contains one service's code. They are built from the same source, so the layers below the last two are shared on disk.

| Image | Size (uncompressed, `docker image inspect`) |
| --- | --- |
| `node:22-alpine` base | 163.7 MB |
| each of the six services | 176.1 MB (base plus 12 MB of dependencies and code) |
| `api` | 174.2 MB |
| `web` | 226.1 MB |

The base is 93 to 99 percent of every image. Going smaller (distroless, or a slimmer Node build) would save tens of MB, not hundreds, and I did not try it. Raw numbers: `docs/benchmarks/phase-6-images.json`.

**One chart, per-workload values.** The chart loops over the `workloads` map. Probe paths, ports, env, resources, HPA and NodePort are per-workload with shared defaults. The cost is that Helm templating with `mergeOverwrite` is harder to read than six flat charts would be; the gain is that a change to rollout strategy or security context happens once. `helm template` stays the way to see what is rendered.

**Datastores stay in Compose, outside the cluster.** Kafka (three brokers) and Postgres keep running from `docker-compose.services.yml`. `up.sh` connects those containers to the `kind` Docker network with their Compose service names as aliases (`kafka-1`, `postgres-services`), so pods reach them by name and Kafka's internal listener works unchanged. Reasons:
1. Memory. The Docker VM has 4 GB. Measured: Kafka brokers plus Postgres use about 0.8 to 1.2 GB; the kind node used 0.75 GB with no workloads and 1.4 to 1.5 GB with the eight workloads running (15 pods at rest, up to 21 when every HPA is at its maximum). Everything together sat at about 2.5 GB, so there was headroom, but not enough to also run three Kafka brokers as pods.
2. Stateful systems on Kubernetes need an operator or StatefulSets, persistent volumes and care with broker identity. That is a different project from this one and would not teach what Phase 6 is for.
3. It matches the planned production target: the stateful pieces will be managed separately from the stateless services.

The cost is that the lab depends on a Docker network trick that is not how a real cluster reaches a database, and the datastores are not covered by anything in the chart. The monolith's `openrole` database is created on the same Postgres by `scripts/k8s/setup-monolith-db.sh`; both its primary and replica URLs point at that single instance, so replication is not exercised here.

**Probes that mean something.**
- Liveness `/healthz`: the process answers, and no Kafka consumer has crashed without being restarted by kafkajs. A crashed consumer would otherwise leave a pod up and silent.
- Readiness `/readyz`: every Postgres pool the service owns answers `SELECT 1`, and the process is not draining. Failing it removes the pod from the Service.
- Startup probe on `/healthz` so slow starts are not killed by liveness.
- Readiness does not check Kafka. A broker outage would fail every pod at once and remove all of them from the Service, which turns a degraded system into a down one.

**Graceful shutdown, needed for zero-failure rollouts.** On SIGTERM a pod sets `draining` (readiness goes 503), keeps serving for 5 s (`SHUTDOWN_DRAIN_MS`) while the endpoint is removed from kube-proxy, answers any request that still arrives with `Connection: close` so keep-alive clients reconnect to another pod, then closes the HTTP and gRPC servers, disconnects Kafka consumers and ends the pools. `terminationGracePeriodSeconds` is 30 and a 20 s hard exit protects against a hang. Rollouts use `maxSurge: 1, maxUnavailable: 0` and `minReadySeconds: 3`.

**gRPC across replicas.** A ClusterIP Service balances connections, not calls, so one long-lived HTTP/2 connection pins to one pod. gRPC callers now use the `round_robin` policy against a headless `<name>-grpc` Service. I did not verify the spread of calls across replicas; I only saw that calls keep working while pods roll.

**Config and secrets.** One ConfigMap (`KAFKA_BROKERS`, `SHUTDOWN_DRAIN_MS`), one Secret (all database URLs, built from `postgres.password` in values). The dev-only password `openrole_dev` is the same one already in the repo's Compose files. Pods take only the keys they use. A checksum annotation restarts pods when either changes. A Kubernetes Secret is base64, not encryption; a real deployment needs sealed secrets or an external secret store, not a values file.

**HPA.** CPU-based on listings, search, matching, ingestion and applications (min 2 except matching, max 4, target 70 percent of a 100 m request, scale-in window 60 s). `notifications`, `api` and `web` are fixed at one replica.

## Kubernetes versus Compose versus k3s on a VPS

| | Docker Compose | kind (this lab) | k3s on one small VPS (planned production) |
| --- | --- | --- | --- |
| Rolling deploys without dropped requests | Not built in; `docker compose up` recreates containers, with a gap unless you add a proxy and scripting | Built in (measured below) | Same as kind |
| Rollback | Re-run with the old image tag by hand | `helm rollback`, 7 to 12 s measured | Same |
| Self-healing and probes | Restart policy and healthcheck only | Liveness, readiness, startup, rescheduling | Same, on one node so no node-failure protection |
| Autoscaling | None | HPA, needs metrics-server | Same, but bounded by one machine's cores |
| Fixed cost | About zero | Measured 0.75 GB of RAM for the node before any pod | Lighter than full Kubernetes by design; I did not measure k3s |
| Things to learn and operate | A YAML file | Manifests or charts, RBAC, networking, addons | Same, plus the VPS: patching, backups, one machine as the failure domain |

I did not run k3s, so the last column is design intent, not measurement.

My honest conclusion: Kubernetes earns its cost when there are several services released independently by more than one person, when releases must not drop traffic, and when load varies enough that scaling matters. For a single developer with eight small workloads on one machine, Compose is simpler and would work. What Kubernetes gave here that Compose could not: rollouts and rollbacks that are one command each and proved safe for HTTP traffic, probes that take a broken pod out of rotation, and a way to scale individual services. What it cost: a day of chart and probe work, about 0.75 GB of RAM before the first pod, and a long list of new ways to be wrong (see the failure write-up). On one small VPS, k3s keeps the same manifests and Helm chart, so I would choose it over Compose only because the deployment practice transfers, and I would still not claim the single node gives high availability.

## Measured results

Everything ran on one Mac, with the kind node, Kafka, Postgres and k6 all on the same eight cores. Raw output in `docs/benchmarks/phase-6-*.json`. The load is the Phase 5 k6 script at 1x (5 applies, 50 views and 10 searches per second) unless noted. These are single runs, not averages.

**Rolling update, 0.1.0 to 0.2.0** (`phase-6-rolling-update.json`). `helm upgrade --wait` while k6 ran for 120 s, upgrade started at second 25.
- `helm upgrade --wait` took 130 s for all eight workloads (matching was at 4 replicas, which is most of that time). The load stopped at 120 s, so about 95 s of the rollout had traffic and the rest did not.
- 8,443 requests, 0 failed, 0 failed checks. 601 of 601 applications reached `submitted`; none compensated.
- An earlier run of the same test, before I added `--wait`, had 7,042 requests with 0 failed, but 2 of 500 applications were compensated (the saga watchdog fired after its 15 s deadline). I overwrote that result file and could not reproduce the failures in the rerun, so I cannot tell you the cause. A likely candidate is consumer-group rebalances during the roll, but I did not confirm it. Treat "zero lost applications during a rollout" as not yet established.

**Bad release and rollback, after the preflight fix** (`phase-6-bad-deploy-rollback.json`). Release 5 is good. Release 6 changes only `postgres.password` to a wrong value, applied under load.
- New pods fail their database preflight and crash-loop, so they never become ready; with `maxUnavailable: 0` the old pods keep serving. `helm upgrade --wait --timeout 60s` timed out after 60.5 s, as intended.
- `helm rollback` to release 5 with `--wait` took **11.5 s**.
- 8,443 requests, 0 failed. 601 of 601 applications submitted, none compensated.
- The first attempt at this test, without the preflight, had 0 failed HTTP requests but 83 compensated applications of 601, with rollback in 6.7 s. See `docs/failures/phase-6-bad-config-consumers.md`.

**HPA under load** (`phase-6-hpa-10x.json`). Ten times the baseline for 150 s (50 applies, 500 views, 100 searches per second), HPAs sampled every 5 s, then 90 s of no load.
- 105,044 requests, 0 failed. About 7,500 applications created in the window (50 per second for 150 s); every one reached `submitted`, none failed.
- Scaled out: `applications` 2 to 4 and `search` 2 to 4, both first changed at the 45 s sample (peak CPU 120 and 262 percent of request); `matching` 3 to 4 at 136 s. `ingestion` (peak 75 percent) and `listings` (peak 35 percent) stayed at 2.
- Scaled in: none of them, in the 90 s after the load ended.

**Memory (Docker VM, 4 GB):** about 2.5 GB used at the end of the 10x run (kind node 1.49 GiB including all pods, Postgres 128 MiB, three brokers 221 to 368 MiB each). Per pod, `kubectl top`: 25 to 45 MiB for services, 38 MiB for the API, 41 to 45 MiB for web. `docs/benchmarks/phase-6-resources.json`.

## Findings that did not go as planned

- **Idle CPU is high and I do not know why.** Every service pod uses 20 to 55 millicores with no traffic (the monolith 2 m, web 5 m). I first suspected the outbox relay's 100 ms poll. I tested 500 ms and 60 s: no meaningful change (about 24 m versus 20 m on listings). I removed all probes: no change. I did not find the cause. Consequence: with a 50 m request and 60 percent target the HPAs pinned at maximum on an idle system, so I raised the request to 100 m and the target to 70 percent. The floor also means scale-in barely works, because adding pods does not lower the per-pod idle cost. This needs profiling (a CPU profile in a pod), not more guessing.
- **Readiness does not stop a pod from consuming Kafka.** Covered in the failure write-up; fixed with a startup preflight.
- A second concurrent `brew install` collided with the first while installing kind, helm and k6; I reran it. Not a project problem.

## What changes at 10x

- Datastores must leave the laptop-style layout: a managed or operator-run Kafka and Postgres, not Compose containers joined to a Docker network.
- The single kind node hides everything about multi-node scheduling: no pod anti-affinity, no PodDisruptionBudgets, no node drains, no topology spread. All of those are missing from the chart.
- Consumers: with 3 partitions per topic, more than 3 replicas of a consumer group sit idle. Scaling a Kafka consumer on CPU is also the wrong signal; lag (KEDA or a custom metric) is the one that matters. Every pod start or stop rebalances a group.
- Connection count: each replica holds its own pools (up to 30 for applications). Postgres is set to 200 connections, so scaling to dozens of replicas needs a pooler.
- Releases: a bad config must fail before it consumes messages, which the preflight now does for the database only. Real progressive delivery (canary, automated rollback on error rate) needs a mesh or controller I did not install.
- Ingress, TLS, network policies and secret management are absent.

## What I did not do

- No Ingress controller or TLS; kind maps NodePorts to host ports (4101 to 4106, 4000, 3000).
- No PodDisruptionBudgets, network policies, or resource quotas.
- No k3s run, no measurement of a real VPS.
- No test of node loss, Kafka outage while the pods run, or Postgres failover from inside the cluster.
- Did not verify that gRPC calls spread across replicas.
- Did not test rollout of the web image against the API during a simultaneous API rollout beyond the successful `--wait`.
- Rolling-update and rollback were each run once.
