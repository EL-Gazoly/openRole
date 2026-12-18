# Openrole

A job board built to practice backend and infrastructure work: replication, partitioning, failover, messaging, Kubernetes and observability. Work is split into phases, each with a decision log in `docs/decisions/`.

Status: Phase 9 done (metrics, traces through Kafka and gRPC, alerts, three chaos experiments with hypotheses; no Sentry or log store, no pod-level chaos). The workflows have not run on GitHub yet and Cloudflare was never applied. Next: Phase 10.

Phase 10 (AI) is done and standalone: local embeddings and a small local language model through Ollama, pgvector search, resume-to-job scores and explanations, evaluated on a synthetic labelled set (see the closing summary below and `docs/decisions/phase-10.md`). It is not yet wired into the Phase 5 services or the web app.

## Run locally

Requires Docker and Node 22+.

```bash
docker compose up -d
./scripts/migrate.sh
./scripts/seed.sh
```

API (port 4000):

```bash
cd apps/api && npm install && npm run build && npm start
```

Web (port 3000):

```bash
cd apps/web && npm install && npm run dev
```

Postgres primary is on `localhost:5440` and the replica on `localhost:5441`.

HA lab (Patroni, three nodes, 4 GB of Docker memory recommended; stop the stack above first):

```bash
docker compose -f docker-compose.ha.yml up -d
node scripts/failover-test.js async 8
./scripts/pitr-test.sh
```

Writes go to `localhost:5450`, reads to `localhost:5451`.

Sharding lab (three shards plus a single-node baseline on ports 5460 to 5463):

```bash
docker compose -f docker-compose.shards.yml up -d
node scripts/seed-shards.js app,single
node scripts/bench-shards.js app
```

The Citus variant is in `docker-compose.citus.yml` (amd64 image, runs emulated on Apple silicon).

Phase 5 services (stop the other labs first; needs about 1.5 GB of Docker memory):

```bash
docker compose -f docker-compose.services.yml up -d
./scripts/services-migrate.sh
(cd services && npm install && npm run build && node dist/tools/create-topics.js)
ENABLE_FAULTS=1 ./scripts/services-run.sh start
node scripts/phase5/smoke.js
node scripts/phase5/failure-tests.js poison
scripts/phase5/load-test.sh 2
```

`ENABLE_FAULTS=1` turns on the test hooks used by the failure tests (poison and flaky resumes, a bouncing mailbox). Leave it off for load tests. The load test runs k6 from the `grafana/k6` Docker image.

Phase 6 (kind and Helm; needs `kind`, `kubectl`, `helm` and `k6`; keep the Phase 5 Compose stack running and stop the host Node services with `scripts/services-run.sh stop`):

```bash
scripts/k8s/build-images.sh 0.1.0
scripts/k8s/setup-monolith-db.sh
scripts/k8s/up.sh 0.1.0
node scripts/phase5/smoke.js
node scripts/k8s/rollout-test.js rolling-update 120 25 -- --set image.tag=0.2.0
node scripts/k8s/hpa-test.js hpa-10x 10 150 90
scripts/k8s/down.sh
```

The cluster maps the services to the same host ports as before (4101 to 4106), the API to 4000 and web to 3000. It needs about 2.5 GB of the 4 GB Docker VM together with Kafka and Postgres.

Phase 7 (Terraform, needs `terraform`, and Moto for the AWS API; the canary needs the Phase 6 cluster running):

```bash
docker run -d --name openrole-moto -p 4566:5000 motoserver/moto:latest
node scripts/infra/tf-bench.js > docs/benchmarks/phase-7-terraform.json
node scripts/deploy/canary.js search 0.4.0 --window 20
scripts/deploy/check-migrations.sh origin/main
```

`canary.js` takes `--set KEY=VALUE` to break the canary pod's environment on purpose. Production and Cloudflare Terraform are validated only, never applied.

Phase 8 (edge and SEO; needs the Phase 1 Postgres pair from `docker compose up -d`, the API and web from above):

```bash
SITE_URL=http://localhost:8080 npm --prefix apps/web run build
SITE_URL=http://localhost:8080 npm --prefix apps/web start
docker compose -f docker-compose.edge.yml up -d
node scripts/phase8/status-codes.js http://localhost:8080 <live-id> <expired-id> <closed-id>
node scripts/phase8/edge-load.js http://localhost:8080 ids.txt 20 20
```

The edge on port 8080 is nginx with a cache, standing in for Cloudflare. `ids.txt` is one published listing id per line. Set `SITE_URL` to the public origin at runtime and build time; canonical URLs and the sitemap use it.

Phase 10 (AI; needs Homebrew `ollama` and about 1.7 GB of model downloads; it runs beside the other labs because pgvector is a separate 256 MB container on port 5490):

```bash
brew install ollama && (ollama serve &)
ollama pull nomic-embed-text && ollama pull all-minilm && ollama pull qwen2.5:1.5b && ollama pull qwen2.5:0.5b
docker compose -f docker-compose.ai.yml up -d
(cd ai && npm install && npm start)
node scripts/phase10/dataset.js
node scripts/phase10/eval.js
node scripts/phase10/eval-product.js docs/benchmarks/phase-10-product.json
node scripts/phase10/eval-safety.js docs/benchmarks/phase-10-safety.json
```

`eval.js` needs only Ollama; the other scripts also need the pgvector container. `eval-product.js` empties the AI service's `listing_embeddings` table before indexing the evaluation set.

Phase 9 (observability and chaos; needs the Phase 5 Compose stack and the services running; stop the Phase 1 containers first, memory is tight):

```bash
cp deploy/observability/.env.example .env   # optional, local Grafana password
docker compose -f docker-compose.observability.yml up -d
./scripts/services-migrate.sh
(cd services && npm install && npm run build)
node scripts/phase9/webhook-sink.js /tmp/p9-webhook.jsonl &
ENABLE_FAULTS=1 ./scripts/services-run.sh start
node scripts/phase9/chaos.js poison
node scripts/phase9/chaos.js kill-matching 20 100
node scripts/phase9/trace-coverage.js docs/benchmarks/phase-9-chaos-steady-trace-coverage.json
```

Grafana is on `localhost:3001` (user `admin`, password from `GRAFANA_ADMIN_PASSWORD`, default `openrole-local`; lab only), Prometheus on 9090, Alertmanager on 9093, Jaeger on 16686, service metrics on each service's HTTP port at `/metrics` and the Kafka exporter on 9308. `OBSERVABILITY=off|metrics|full` selects what the services emit. `OUTBOX_POLL_MS` and `KAFKAJS_IDLE_FIX=0` are tuning and test switches. Chaos experiments are `poison`, `steady`, `kill-matching` (`OUTAGE=<seconds>`) and `kill-broker`. Results are in `docs/benchmarks/phase-9-*`, the incidents in `docs/failures/phase-9-*`.

## Layout

- `apps/api`: NestJS API
- `apps/web`: Next.js frontend
- `ai`: Phase 10 AI service (semantic search, match score, explanation) and its pgvector schema
- `services`: Phase 5 microservices, event and gRPC contracts, per-service tables
- `deploy`: Helm chart (with canary support) and kind configuration
- `deploy/edge`: nginx cache config used as the local CDN
- `deploy/observability`: Prometheus rules, Alertmanager, Jaeger and Grafana configuration and dashboard
- `scripts/phase9`: chaos experiments, trace coverage, overhead and idle CPU measurements
- `infra/terraform`: modules, staging and production environments, Cloudflare config, `CONTRACT.md`
- `.github/workflows`: `ci.yml` and `deploy.yml`
- `db`: migrations and seed data
- `infra`: Postgres replication and Patroni setup
- `scripts`: migration, seed, benchmark and replication lag scripts
- `docs/decisions`: decision log per phase
- `docs/benchmarks`: raw benchmark output
- `docs/interviews`: interview summary per phase
- `docs/failures`: failure write-ups

## The ten phases in one page

1. **Core app.** Modular NestJS monolith, Next.js frontend, Postgres primary and replica; reads routed to the replica and replication lag measured.
2. **Data scale.** Monthly partitions for listings and applications, archiving, millions of seeded rows, query plans before and after.
3. **High availability.** Three-node Patroni, primary killed under load (failover time, data loss and client errors measured for asynchronous and synchronous replication), point-in-time recovery restored, failure write-up.
4. **Sharding.** Application-level sharding by employer, then Citus; the cross-shard query problem written up.
5. **Microservices and messaging.** Six services, three-broker Kafka, outbox and inbox, retry and dead-letter topics, an apply saga with compensation, load tests at 1x to 20x and failure tests (killed consumer, poison message, broker restart, duplicates).
6. **Containers and Kubernetes.** Multi-stage images, Helm on kind, probes, HPA, rolling deploys and rollback.
7. **Infrastructure and delivery.** Terraform validated against Moto, GitHub Actions workflows, canary release, migration-safety check. Production and Cloudflare were never applied, and the workflows have not run on GitHub.
8. **Edge and SEO.** Real 404 and 410 for jobs, `JobPosting` JSON-LD, sitemaps, an nginx edge standing in for Cloudflare.
9. **Observability and chaos.** Metrics, JSON logs, traces through Kafka and gRPC, Prometheus, Alertmanager, Jaeger and Grafana, chaos tests; see `docs/decisions/phase-9.md` for what was finished.
10. **AI.** Local embeddings in pgvector beat the Phase 5 stand-in vectors from 0.31 to 0.86 precision at 10 on a synthetic labelled set, but plain keyword search tied them where the wording overlapped; keyword stuffing beats the score and is only flagged.

Across all phases the numbers come from a laptop with a 4 GB Docker VM, so they are lab results, not production claims. Several results are negative or partial and are written down in the decision logs: the Phase 5 services are not connected to the monolith, the workflows never ran on GitHub, Cloudflare was never applied, and the AI service is not wired into the product.
