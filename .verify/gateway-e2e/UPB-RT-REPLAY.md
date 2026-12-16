# RT replay check (staging): steps for UPB

Goal: show that replaying an already-rotated refresh token makes the core revoke the gateway grant, and that the
gateway then fails cleanly ("expired or was revoked" with a connect link). Staging only, for the fixture
suite-e2e-stg-1 (Notivelo user id `01a27a41-785b-7580-ae6b-c896b04600ef`). Do this after UPB's own token checks.

The script `upb-rt-replay.ts` never prints a token. It prints timestamps, the HTTP status and the OAuth error code
only. It keeps the old refresh token in memory, in the Notivelo staging container, and never writes it anywhere.

## Steps

0. **Get the script** (on CT129, or wherever you run docker for Notivelo staging):
   ```sh
   git fetch origin casa/e5a2276a-gateway-e2e-on-staging-d
   git show origin/casa/e5a2276a-gateway-e2e-on-staging-d:.verify/gateway-e2e/upb-rt-replay.ts > /tmp/upb-rt-replay.ts
   ```
   (Or copy the file from GitHub at that branch.)

1. **Copy it into the Notivelo staging container.** It must sit two levels under `/app` because it imports
   `../../server/…`:
   ```sh
   docker exec -u 0 <notivelo-staging> mkdir -p /app/.verify/gateway-e2e
   docker cp /tmp/upb-rt-replay.ts <notivelo-staging>:/app/.verify/gateway-e2e/upb-rt-replay.ts
   docker exec -u 0 <notivelo-staging> chown -R 1000:1000 /app/.verify
   ```

2. **Tell the tester (via the manager) "replay ready".** The tester disconnects and reconnects suite-e2e-stg-1, so
   that only Docs has a cached access token, and answers **"start"**. Don't run the script before "start": the
   reconnect replaces the grant.

3. **Run it:**
   ```sh
   docker exec -w /app -e USER_ID=01a27a41-785b-7580-ae6b-c896b04600ef <notivelo-staging> \
     node --import tsx .verify/gateway-e2e/upb-rt-replay.ts
   ```
   It prints `<time> grant found; waiting for the gateway to rotate it - trigger a refresh now`.
   **Relay "waiting"** to the tester. The script waits up to 30 min.

4. The tester calls `sheets_list_workspaces`. The gateway refreshes for Sheets, which rotates the refresh token. The
   script then prints:
   ```
   <time> rotated; replaying the old refresh token once
   <time> replay status <http status> error <oauth error>
   ```
   Expected: `replay status 400 error invalid_grant`. **Send these lines to the tester.** If the core log shows the
   grant being revoked for the replay, include that line too.

5. The tester calls `slides_list_workspaces`, which needs a refresh. Expected: "The connection to Slides has expired
   or was revoked" with a connect link, and `GET /api/mcp-gateway` shows `connected:false`.

6. **Clean up:**
   ```sh
   docker exec -u 0 <notivelo-staging> rm -rf /app/.verify
   ```

## If it fails
- `no grant for this user: connect first`: the grant was dropped. Ask the tester to reconnect, then go back to step 2.
- `cannot unseal (different secret?)`: the script isn't running inside the Notivelo staging container (different
  JWT_SECRET).
- `gateway not configured in this container`: the wrong container, or the gateway env is missing.
- `grant disappeared before the replay`: the user disconnected, or a refresh failed meanwhile. Reconnect and retry.
- `no rotation within 30 min`: nobody triggered a refresh. Ask the tester to call an app that has no cached token.
