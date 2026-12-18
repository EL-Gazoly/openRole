#!/bin/bash
cd "$(dirname "$0")/../.." || exit 1
kind delete cluster --name openrole
for c in kafka-1 kafka-2 kafka-3 postgres-services; do
  name=$(docker compose -f docker-compose.services.yml ps -q "$c" | xargs docker inspect --format '{{.Name}}' | tr -d /)
  docker network disconnect kind "$name" 2>/dev/null || true
done
