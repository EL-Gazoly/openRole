#!/bin/bash
# Fails if a migration added or changed since BASE contains a statement the previous release cannot survive.
# Usage: scripts/deploy/check-migrations.sh [base-ref]   (default origin/main, or HEAD~1 when that does not exist)
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${1:-origin/main}
git rev-parse --verify -q "$BASE" >/dev/null || BASE=HEAD~1
files=$(git diff --name-only --diff-filter=AM "$BASE" -- 'db/migrations/*.sql' 'services/db/*/*.sql')
[ -z "$files" ] && { echo "no migration changes since $BASE"; exit 0; }
bad=0
for f in $files; do
  hits=$(grep -inE 'drop[[:space:]]+(table|column|index|constraint)|rename[[:space:]]+(to|column)|set[[:space:]]+not[[:space:]]+null|alter[[:space:]]+column[[:space:]]+.*[[:space:]]type|truncate' "$f" || true)
  if [ -n "$hits" ]; then
    echo "$f is not expand-safe:"; echo "$hits"; bad=1
  else
    echo "$f ok"
  fi
done
exit $bad
