# Cleaning up a Docker daemon that several runners share

The self-hosted Linux runners of one host share one Docker daemon and one home directory. A job's cleanup therefore runs beside other
jobs' pulls, loads, builds and containers.

## Never `docker image prune` or `docker system prune` while jobs run

On 2026-12-22 the `docker` check of a pull request failed with `lease does not exist` while another runner's cleanup ran its prunes.

Cause (strongly supported: the host runs Docker 29 with the containerd image store, and the failure is reproduced below): with that
store, `docker image prune` first deletes **every** lease labelled `moby/prune.images`
([image_prune.go](https://github.com/moby/moby/blob/docker-v29.7.2/daemon/containerd/image_prune.go)). A pull in progress holds such a
lease, and in current Docker 29 so does a load. No filter helps: the leases go before `until=` or `dangling` is looked at.

Reproduced 2026-12-22 in throwaway Docker-in-Docker daemons (containerd image store), a pull or load loop beside a prune loop; failed/runs:

| Beside the loop | pull 27.5 | pull 28.5 | pull 29.10 | load 27.5 | load 28.5 | load 29.10 |
|---|---|---|---|---|---|---|
| nothing | 0/7 | 0/7 | 0/6 | 0/6 | 0/5 | 0/5 |
| `image prune -f` | 65/65 | 64/64 | 64/64 | 0/5 | 0/5 | 57/57 |
| `image prune -f --filter until=24h` | 68/68 | 69/69 | 68/68 | 0/5 | 0/5 | 62/62 |
| `builder prune -af --filter until=24h --keep-storage 8GB` | 0/6 | 0/7 | 0/6 | 0/4 | 0/4 | 0/4 |

A host-wide lock was rejected: the runner pulls a job's service containers before its first step, so a workflow cannot make those pulls
take the lock.

## What happens instead

Jobs remove what they made by name (`ci.yml` its image, `site.yml` its container and the tags that run made). Then the post step of
`.github/actions/runner-cleanup` calls `docker-sweep.cjs`, which removes objects **one by one, by id or name**. Only a killed job's
running container is forced; otherwise Docker itself refuses whatever a container uses. Untagged images go by their
`moby-dangling@<id>` name, so one that a job has just tagged stays. There is no lock to leave behind: a sweep that is killed is
finished by the next job's.

| What | Removed when |
|---|---|
| Containers | stopped for 3 h; running for 3 h if a job of ours named them (`buildx_buildkit_*`, `nv-pg-test-*`, `nv-pg-tls-*`, `site-smoke-*`) |
| Volumes | unused and anonymous, after 10 min (Postgres data of a killed job, or of a service container: the runner leaves one per job); unused builder state after 3 h |
| Networks | `github_network_*` without containers, after 3 h |
| Images | untagged, or a job's own (`noteapp:ci-*`, `site-test*`, `notivelo-site`), 3 h after they were last tagged |
| Images, disk ≥ 70 % | every unused one last tagged 3 h ago, except those jobs start (postgres, ubuntu, python, buildkit) |
| Daemon build cache | `builder prune`: unused for 24 h and beyond 8 GB; disk ≥ 70 %: unused for 1 h and beyond 2 GB |

Known remaining risk: removing an image at the very moment another job loads one with the same layers can leave the loaded image without
them ("parent snapshot ... does not exist" when a container is created). Seen in 2 of 24 loads beside a non-stop load-and-remove loop on a
slow disk, not in 312 loads on a fast one. It needs a hit within milliseconds, and the sweep removes images only hours after a killed job.

The sweep stops after 5 minutes, so a hanging daemon does not use up the job's time.

3 h is longer than any job that uses the cleanup may run. At 85 % after a sweep the job gets a warning annotation.

The npm cache (`~/.npm`) is shared too: above 3 GB only content files older than 3 h go, oldest first, and
unfinished downloads (`tmp`) that old. npm downloads a missing one again.

`tests/runner-cleanup.test.ts` tests the rules and fails when a workflow or script brings a prune back, starts an image that a full disk
would remove, or gets a timeout of 3 h or more.

## Postgres for `check (postgres)`: a step, not a service

Since 2026-12-31 the six `check (postgres)` shards start their Postgres in a step (`scripts/ci/pg-test-db.sh start`) and remove it in an
`always()` step (`stop`), instead of `services: postgres`.

Why: for a job with `services:` (or `container:`) the runner creates a Docker network (`github_network_*`) before the first step and
removes it after the last. On the host that is a new bridge with its own address, and virtual interfaces, appearing and disappearing
many times an hour. On 2026-12-30 a full e2e run failed with `net::ERR_NETWORK_CHANGED` in Chromium, and every failure fell within
seconds of such a start or stop on another runner of the group. That is a match in time, **not a proven cause**: other runs had many
such starts and stops with no failure near them. The step takes that churn away whether or not it was the cause.

How:

- `docker run --network host`: the container gets no network of its own, so Docker makes no network, bridge or veth pair for it.
- Postgres listens on `127.0.0.1` only, on a random port between 20000 and 29999 (below the range the system hands out for outgoing
  connections and `listen(0)`). If the port is taken, Postgres exits with "Address already in use" and the script tries another.
- Ready means: this container's own log says it listens on that port, and `pg_isready` answers there. Up to 100 s, as the service's
  health check allowed; then the job fails with the container's log.
- The container is named `nv-pg-test-<run>-<attempt>-<shard index>`, so jobs on one host cannot collide, and a job removes only its own
  (`docker rm -f -v`, which takes the data volume too). A job killed before its last step leaves the container running: the sweep
  removes it after 3 h (table above), and its volume 10 minutes later.
- Image, database, user and password are the ones the service had, and `DATABASE_URL` has the same form, so the tests do not change.

Still on Docker's default bridge (a veth pair per container, no new network): the TLS check's Postgres (`nv-pg-tls-*`, one shard),
the `docker` job's builder and `docker run`s, and `site.yml`. `desktop-linux.yml` uses a job container, so the runner makes a network
for it. To go back: restore the `services:` block in `ci.yml` (revert the change).

## On the runner host

A scheduled job on the host has the same race if it runs `docker image prune` or `docker system prune`, at any filter. Use the same
sweep: `node .github/actions/runner-cleanup/docker-sweep.cjs --ci-host` (needs only Node 20, `docker-sweep.cjs` and `host.cjs`), or stop
all runners first. Setup: docs/ci-runners.md, "Backstop".
