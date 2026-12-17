#!/bin/bash
# Usage: scripts/k8s/build-images.sh [version]   builds openrole/<name>:<version> for all eight images
set -euo pipefail
cd "$(dirname "$0")/../.."
V=${1:-0.1.0}
for s in listings search matching ingestion applications notifications; do
  docker build -q --build-arg SERVICE=$s --build-arg VERSION="$V" -t openrole/$s:"$V" services >/dev/null
  echo "built openrole/$s:$V"
done
docker build -q -t openrole/api:"$V" apps/api >/dev/null && echo "built openrole/api:$V"
docker build -q -t openrole/web:"$V" apps/web >/dev/null && echo "built openrole/web:$V"
