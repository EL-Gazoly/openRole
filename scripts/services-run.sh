#!/bin/bash
# Starts or stops the six Phase 5 services as background Node processes.
# Usage: scripts/services-run.sh start|stop|restart [service...]
set -euo pipefail
cd "$(dirname "$0")/../services"
ALL="listings search matching ingestion applications notifications"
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
    nohup node "dist/$s/main.js" > ".run/$s.log" 2>&1 &
    echo $! > "$pidf"
  fi
done
