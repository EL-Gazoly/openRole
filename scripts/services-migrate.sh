#!/bin/bash
# Applies services/db/<service>/*.sql to each service database, skipping applied files.
set -euo pipefail
cd "$(dirname "$0")/.."
psql_db() { local db=$1; shift; docker compose -f docker-compose.services.yml exec -T postgres-services psql -U openrole -d "$db" -v ON_ERROR_STOP=1 -q "$@"; }
for dir in services/db/*/; do
  svc=$(basename "$dir")
  db="${svc}_db"
  psql_db "$db" -c "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
  for f in "$dir"*.sql; do
    name=$(basename "$f")
    applied=$(psql_db "$db" -Atc "SELECT 1 FROM schema_migrations WHERE name='$name'")
    if [ -z "$applied" ]; then
      echo "$svc: applying $name"
      psql_db "$db" < "$f"
      psql_db "$db" -c "INSERT INTO schema_migrations(name) VALUES ('$name')"
    fi
  done
done
