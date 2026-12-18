#!/bin/bash
# Creates the monolith database on the services Postgres, applies db/migrations and the seed.
set -euo pipefail
cd "$(dirname "$0")/../.."
psql_svc() { docker compose -f docker-compose.services.yml exec -T postgres-services psql -U openrole -v ON_ERROR_STOP=1 -q "$@"; }
psql_svc -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='openrole'" | grep 1 >/dev/null || psql_svc -d postgres -c "CREATE DATABASE openrole"
if [ -z "$(psql_svc -d openrole -Atc "SELECT to_regclass('public.listings')")" ]; then
  for f in db/migrations/*.sql db/seed.sql; do psql_svc -d openrole < "$f"; done
fi
