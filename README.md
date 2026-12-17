# Openrole

A job board built to practice backend and infrastructure work: replication, partitioning, failover, messaging, Kubernetes and observability. Work is split into phases, each with a decision log in `docs/decisions/`.

Status: Phase 2 done (monthly partitioning and archiving). Next: Phase 3, high availability.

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

## Layout

- `apps/api`: NestJS API
- `apps/web`: Next.js frontend
- `db`: migrations and seed data
- `infra`: Postgres replication setup
- `scripts`: migration, seed, benchmark and replication lag scripts
- `docs/decisions`: decision log per phase
- `docs/benchmarks`: raw benchmark output
