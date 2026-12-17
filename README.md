# Openrole

A job board built to practice backend and infrastructure work: replication, partitioning, failover, messaging, Kubernetes and observability. Work is split into phases, each with a decision log in `docs/decisions/`.

Status: Phase 6 done (multi-stage images, Helm chart, kind cluster with probes, HPA, measured rolling update and rollback). Next: Phase 7.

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

## Layout

- `apps/api`: NestJS API
- `apps/web`: Next.js frontend
- `services`: Phase 5 microservices, event and gRPC contracts, per-service tables
- `deploy`: Helm chart and kind configuration
- `db`: migrations and seed data
- `infra`: Postgres replication and Patroni setup
- `scripts`: migration, seed, benchmark and replication lag scripts
- `docs/decisions`: decision log per phase
- `docs/benchmarks`: raw benchmark output
- `docs/interviews`: interview summary per phase
- `docs/failures`: failure write-ups
