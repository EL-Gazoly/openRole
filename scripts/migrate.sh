#!/bin/bash
# Applies db/migrations/*.sql to the primary in order, skipping ones already applied.
set -euo pipefail
cd "$(dirname "$0")/.."
psql_primary() { docker compose exec -T postgres-primary psql -U openrole -d openrole -v ON_ERROR_STOP=1 -q "$@"; }
psql_primary -c "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
for f in db/migrations/*.sql; do
  name=$(basename "$f")
  applied=$(psql_primary -Atc "SELECT 1 FROM schema_migrations WHERE name='$name'")
  if [ -z "$applied" ]; then
    echo "applying $name"
    psql_primary < "$f"
    psql_primary -c "INSERT INTO schema_migrations(name) VALUES ('$name')"
  else
    echo "skip $name"
  fi
done
