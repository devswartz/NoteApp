#!/usr/bin/env bash
# CI: the throwaway Postgres of one "check (postgres)" job (ci.yml), started and removed by the job's own steps.
#
#   NV_PG_NAME=<container name, unique per job> scripts/ci/pg-test-db.sh start     writes DATABASE_URL to $GITHUB_ENV
#   NV_PG_NAME=<the same name>                  scripts/ci/pg-test-db.sh stop [job status]
#
# Why not `services: postgres`: for a service the runner creates a Docker network per job and removes it at the end,
# which adds and removes a bridge and virtual interfaces on the runner host while other runners' jobs work there
# (docs/ci/runner-cleanup.md, "Postgres for check (postgres)"). This container uses the host's network instead
# (--network host: no network, bridge or veth pair is made) and listens on 127.0.0.1 only, on a port of its own.
# Same image, database, user and password as the service had.
set -euo pipefail

# Lower case on purpose: tests/runner-cleanup.test.ts reads `image=` to check that a full disk's sweep keeps it.
image=public.ecr.aws/docker/library/postgres:17
NAME=${NV_PG_NAME:?set NV_PG_NAME to a container name that is unique to this job}
WAIT_S=${NV_PG_WAIT_S:-100}

remove() { docker rm -f -v "$NAME" >/dev/null 2>&1 || true; }
logs() { echo "--- last lines of the Postgres log ($NAME)"; docker logs --tail "${1:-60}" "$NAME" 2>&1 || true; echo "---"; }

start() {
  local t0=$SECONDS attempt port deadline
  for attempt in 1 2 3 4 5; do
    # Below Linux's range for outgoing connections and listen(0) (32768 and up), which the tests and other jobs use all the time.
    port=$((20000 + (RANDOM * 32768 + RANDOM) % 10000))
    remove
    docker run -d --name "$NAME" --network host \
      -e POSTGRES_PASSWORD=pg -e POSTGRES_DB=nvtest -e PGPORT="$port" \
      "$image" postgres -p "$port" -c listen_addresses=127.0.0.1 >/dev/null
    deadline=$((SECONDS + WAIT_S))
    while [ "$SECONDS" -lt "$deadline" ]; do
      [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ] || break
      # Ready only when THIS server says it listens on the port (the set-up server of a first start listens on no TCP port,
      # and without the line the port could be another job's Postgres), and it answers there.
      if grep -qF "listening on IPv4 address \"127.0.0.1\", port $port" <<< "$(docker logs "$NAME" 2>&1 || true)" &&
        docker exec "$NAME" pg_isready -q -h 127.0.0.1 -p "$port" -U postgres -d nvtest; then
        echo "DATABASE_URL=postgres://postgres:pg@127.0.0.1:$port/nvtest" >> "${GITHUB_ENV:-/dev/stdout}"
        echo "Postgres $(docker exec "$NAME" postgres -V | awk '{print $3}') ready after $((SECONDS - t0)) s: container $NAME," \
          "network mode $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$NAME"), 127.0.0.1:$port"
        return 0
      fi
      sleep 1
    done
    if grep -q 'Address already in use' <<< "$(docker logs "$NAME" 2>&1 || true)"; then
      echo "Port $port is taken (attempt $attempt of 5): trying another one."
      continue
    fi
    logs 80
    echo "::error title=Postgres did not start::Container $NAME exited or was not ready on 127.0.0.1:$port within $WAIT_S s; its log is above."
    remove
    return 1
  done
  logs 80
  echo "::error title=Postgres did not start::No free port for $NAME in five attempts; its log is above."
  remove
  return 1
}

case "${1:-}" in
  start) start ;;
  stop)
    # The log helps only when the job did not pass.
    if [ "${2:-success}" != success ]; then logs 40; fi
    remove
    # Said only when it is true: the name no longer exists on the daemon.
    if docker container inspect "$NAME" >/dev/null 2>&1; then
      echo "::warning title=Postgres container left behind::Could not remove $NAME; the runner cleanup's sweep removes it after 3 h."
    else
      echo "Container $NAME and its data volume are gone."
    fi
    ;;
  *) echo "usage: NV_PG_NAME=<name> $0 start | stop [job status]" >&2; exit 2 ;;
esac
