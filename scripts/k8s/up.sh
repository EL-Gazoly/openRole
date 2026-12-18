#!/bin/bash
# Creates the kind cluster, joins the Compose datastores to its network, loads images, installs metrics-server and the chart.
# Usage: scripts/k8s/up.sh [tag]   (needs docker-compose.services.yml running and images built with build-images.sh)
set -euo pipefail
cd "$(dirname "$0")/../.."
TAG=${1:-0.1.0}
kind get clusters | grep -x openrole >/dev/null || kind create cluster --config deploy/kind/cluster.yaml --wait 120s

kubectl config use-context kind-openrole

for c in kafka-1 kafka-2 kafka-3 postgres-services; do
  name=$(docker compose -f docker-compose.services.yml ps -q "$c" | xargs docker inspect --format '{{.Name}}' | tr -d /)
  docker network connect --alias "$c" kind "$name" 2>/dev/null || true
done

for i in listings search matching ingestion applications notifications api web; do
  kind load docker-image "openrole/$i:$TAG" --name openrole
done

kubectl apply -f deploy/kind/metrics-server.yaml
helm upgrade --install openrole deploy/helm/openrole --set image.tag="$TAG" --wait --timeout 180s
