#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose exec -T postgres-primary psql -U openrole -d openrole -v ON_ERROR_STOP=1 -q < db/seed.sql
