#!/bin/bash
# Usage: scripts/phase5/load-test.sh <multiplier> [duration]
# Runs the k6 scenarios at <multiplier> times the expected traffic, samples consumer lag, then reports.
set -euo pipefail
cd "$(dirname "$0")/../.."
M=${1:?multiplier}; DUR=${2:-60s}
OUT=docs/benchmarks
START=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
node scripts/phase5/lag-sampler.js "$OUT/phase-5-lag-${M}x.jsonl" &
SAMPLER=$!
trap 'kill $SAMPLER 2>/dev/null || true' EXIT
docker run --rm -i -v "$PWD/scripts/phase5:/scripts:ro" -v "$PWD/$OUT:/out" grafana/k6 run \
  -e MULT="$M" -e DURATION="$DUR" --summary-export="/out/phase-5-k6-${M}x.json" /scripts/load.k6.js | tail -n 40
# wait for the pipeline to drain
for i in $(seq 1 120); do
  open=$(docker compose -f docker-compose.services.yml exec -T postgres-services psql -U openrole -d applications_db -Atc "SELECT count(*) FROM applications WHERE created_at >= '$START' AND status IN ('pending','scored')")
  [ "$open" = 0 ] && break
  sleep 2
done
sleep 3
kill $SAMPLER 2>/dev/null || true
node scripts/phase5/load-report.js "$M" "$START" "$OUT/phase-5-k6-${M}x.json" "$OUT/phase-5-lag-${M}x.jsonl"
