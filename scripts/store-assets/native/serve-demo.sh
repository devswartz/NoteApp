#!/usr/bin/env bash
# Starts the real server on 127.0.0.1:$PORT (default 4417) with the store demo data (seed.ts) in a new DATA_DIR, waits for it,
# and writes the ids to open to <data dir>/ids.env. Only for the CI store screenshots (.github/workflows/store-screenshots.yml):
# the server and its throwaway DEMO_PASSWORD live only on the runner. Needs `npm ci` first.
#   DEMO_PASSWORD=<pw> bash scripts/store-assets/native/serve-demo.sh <empty data dir>
set -euo pipefail
DATA="${1:?usage: serve-demo.sh <empty data dir>}"
: "${DEMO_PASSWORD:?set DEMO_PASSWORD}"
export PORT="${PORT:-4417}"
export DATA_DIR="$DATA" PUBLIC_URL="http://127.0.0.1:$PORT" RATE_LIMIT=off SIGNUP_MODE=open
unset SEED_DEMO
mkdir -p "$DATA"
node --import tsx scripts/store-assets/native/seed.ts
node --import tsx server/index.ts > "$DATA/server.log" 2>&1 &
echo $! > "$DATA/server.pid"
for _ in $(seq 1 90); do
  curl -fsS "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1 && break
  sleep 1
done
curl -fsS "http://127.0.0.1:$PORT/api/health" || { echo "::error::the demo server did not start"; cat "$DATA/server.log"; exit 1; }
echo
BASE="http://127.0.0.1:$PORT" node scripts/store-assets/native/ids.mjs | tee "$DATA/ids.env"
