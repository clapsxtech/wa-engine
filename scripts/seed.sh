#!/usr/bin/env bash
# Usage: BASE=https://wa-engine.<you>.workers.dev ADMIN_TOKEN=... bash scripts/seed.sh
set -euo pipefail
BASE=${BASE:-http://localhost:8787}
: "${ADMIN_TOKEN:?set ADMIN_TOKEN}"
DIR=$(cd "$(dirname "$0")" && pwd)
node -e 'process.stdout.write(JSON.stringify(require(process.argv[1]).templates))' "$DIR/seed.json" |
  curl -sf -X PUT "$BASE/admin/templates" -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' --data-binary @- ; echo
node -e 'process.stdout.write(JSON.stringify(require(process.argv[1]).flows))' "$DIR/seed.json" |
  curl -sf -X PUT "$BASE/admin/flows" -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' --data-binary @- ; echo
