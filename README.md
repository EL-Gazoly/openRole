# Openrole

A job board built to practice backend and infrastructure work: replication, partitioning, failover, messaging, Kubernetes and observability. Work is split into phases, each with a decision log in `docs/decisions/`.

Status: Phase 5 done (six services, gRPC, Kafka with outbox, retry and dead-letter topics, apply saga). Next: Phase 6.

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

## Layout

- `apps/api`: NestJS API
- `apps/web`: Next.js frontend
- `services`: Phase 5 microservices, event and gRPC contracts, per-service tables
- `db`: migrations and seed data
- `infra`: Postgres replication and Patroni setup
- `scripts`: migration, seed, benchmark and replication lag scripts
- `docs/decisions`: decision log per phase
- `docs/benchmarks`: raw benchmark output
- `docs/interviews`: interview summary per phase
- `docs/failures`: failure write-ups
