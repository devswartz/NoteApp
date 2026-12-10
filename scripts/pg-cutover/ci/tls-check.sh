#!/usr/bin/env bash
# CI: the cutover tool and the server's Postgres client honour sslmode=verify-full and sslrootcert from the URL.
# Starts a TLS-only Postgres 17 (its own throwaway CA), then:
#   verify-full + the right CA       -> PASS, TLS on
#   verify-full + a different CA     -> refused
#   verify-full + a wrong host name  -> refused
# Usage: scripts/pg-cutover/ci/tls-check.sh [port]   (needs docker and openssl)
set -euo pipefail
PORT=${1:-55433}
mkdir -p .tmp
D=$(mktemp -d "$PWD/.tmp/tls.XXXXXX")
# Windows (Git Bash, local runs): node and docker want a native path.
D=$(cygpath -m "$D" 2>/dev/null || echo "$D")
NAME=nv-pg-tls-$$
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
pushd "$D" >/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=nv-test-ca" -keyout ca.key -out ca.crt 2>/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=other-ca" -keyout other.key -out other.crt 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout server.key -out server.csr 2>/dev/null
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\n' > san.ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 -extfile san.ext -out server.crt 2>/dev/null
chmod 0644 server.crt server.key
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=pg -e POSTGRES_DB=tlstest -p "$PORT:5432" \
  -v "$D/server.crt:/certs/server.crt:ro" -v "$D/server.key:/certs/server.key.in:ro" \
  --entrypoint bash postgres:17 -c 'cp /certs/server.key.in /tmp/server.key && chown postgres /tmp/server.key && chmod 600 /tmp/server.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/certs/server.crt -c ssl_key_file=/tmp/server.key' >/dev/null
for i in $(seq 60); do docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
sleep 2
popd >/dev/null
TOOL="node scripts/pg-cutover/cutover.mjs check --require-tls"
echo "== verify-full, right CA"
DATABASE_URL="postgres://postgres:pg@127.0.0.1:$PORT/tlstest?sslmode=verify-full&sslrootcert=$D/ca.crt" $TOOL
echo "== verify-full, right CA, via DATABASE_URL_FILE"
printf 'postgres://postgres:pg@localhost:%s/tlstest?sslmode=verify-full&sslrootcert=%s\n' "$PORT" "$D/ca.crt" > "$D/url"
env -u DATABASE_URL DATABASE_URL_FILE="$D/url" $TOOL
echo "== verify-full, other CA (must be refused)"
if DATABASE_URL="postgres://postgres:pg@127.0.0.1:$PORT/tlstest?sslmode=verify-full&sslrootcert=$D/other.crt" $TOOL; then echo "FAIL: accepted a server certificate from the wrong CA"; exit 1; fi
echo "== verify-full, wrong host name (must be refused)"
if DATABASE_URL="postgres://postgres:pg@127.0.0.2:$PORT/tlstest?sslmode=verify-full&sslrootcert=$D/ca.crt" $TOOL 2>/dev/null; then echo "FAIL: accepted a certificate for another host"; exit 1; fi
echo "== the server itself on verify-full"
env -u DATABASE_URL DB_DRIVER=postgres DATABASE_URL_FILE="$D/url" PG_SCHEMA=tlsapp node --import tsx -e "const { db } = await import('./server/db.ts'); console.log('server db ok, users:', db.prepare('SELECT count(*) AS n FROM users').get().n); process.exit(0)"
echo "PASS tls-check"
