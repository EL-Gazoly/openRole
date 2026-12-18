#!/bin/bash
# Starts or stops the six Phase 5 services (and the Kafka exporter) as background Node processes.
# Usage: scripts/services-run.sh start|stop|restart [service...]
# OBSERVABILITY=off|metrics|full (default full) switches tracing and metrics; logs are JSON in services/.run/<service>.log.
set -euo pipefail
cd "$(dirname "$0")/../services"
ALL="listings search matching ingestion applications notifications kafka-exporter"
cmd=${1:-start}; shift || true
svcs=${*:-$ALL}
mkdir -p .run
for s in $svcs; do
  pidf=".run/$s.pid"
  if [ "$cmd" = stop ] || [ "$cmd" = restart ]; then
    [ -f "$pidf" ] && kill "$(cat "$pidf")" 2>/dev/null || true
    rm -f "$pidf"
  fi
  if [ "$cmd" = start ] || [ "$cmd" = restart ]; then
    entry="dist/$s/main.js"; [ "$s" = kafka-exporter ] && entry="dist/tools/kafka-exporter.js"
    OTEL_SERVICE_NAME=$s nohup node -r ./dist/shared/tracing.js "$entry" > ".run/$s.log" 2>&1 &
    echo $! > "$pidf"
  fi
done
