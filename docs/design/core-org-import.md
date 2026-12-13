# N1: importing Notivelo's workspaces into the identity core (operator runbook)

Status: tooling built on `feat/core-org-import-n1` (not released). Spec: Church Platform
`notivelo-core-org-authority-change-spec.md` §1 (id mapping, personal classification), §7 row **N1**; orgs contract
v0.4.1 §7, §7.1–7.3, §13.3 (imports as built), §14.2 (batch release); core-prod runbook §17 "Imports". N0 (migration
039, flag, `notivelo-core` service token) is a separate branch: `feat/core-org-authority-n0`.

**Who runs it:** Homelab (ops) on CT115 for the Notivelo side, UPB/ops on CT120 for the core side. Never from a
developer PC, never against prod from CI.

## What the tool does

`scripts/core-import/` (TypeScript, run with the server's own `tsx` and DB settings; it never runs migrations):

| Command | Reads / writes | Output |
|---|---|---|
| `export --out <plan>` `[--personal <ws>]… [--team <ws>]… [--app-roles legacy\|none]` | Notivelo DB **read-only** (SQLite or Postgres, same env as the server) | the **plan** (0600). It holds invitation **emails**: keep it on the server, never print, copy into chat or commit it |
| `export-accounts --out <users.json>` | Notivelo DB **read-only** | the core's **account import file** (format `notivelo-account-import/1`, see "Account top-up"), 0600, never overwritten (no `--force`). It holds **emails and bcrypt hashes**. Prints counts only |
| `accounts-receipt --receipt <core receipt>…` | Notivelo DB **read-only** + the core's account import receipt(s) (`notivelo-account-import-receipt/1`, no emails or hashes) | counts only: status/refusal with what to do, accounts created / exists_same / conflict / failed, conflicts by already linked / never linked, `password_drift`; exit 0 only when completed with 0 conflicts and 0 failed |
| `summary --plan <plan> [--receipt <r>]…` | plan, receipts | what the owner reviews: workspace names, ids, member and invite **counts**, classification with the reason, receipt totals. No emails, no user names |
| `import --plan <plan> --receipts <dir> --dry-run [--on-conflict keep_higher]` | core `PUT /v1/imports/*?dry_run=true` | `receipt-dry-run-<time>.json` (no emails) |
| `import --plan <plan> --receipts <dir> --dry-run-receipt <file> [--on-conflict keep_higher]` | core `PUT /v1/imports/*` (real) | `receipt-real-<time>.json`. Refused unless the dry-run receipt is for this exact plan, made with the same `--on-conflict`, and clean, and no workspace is still ambiguous |
| `load-mapping --plan <plan> --receipt <real receipt> --backup-dir <dir>` | Notivelo DB (writes `org_workspaces`, `core_ignored_orgs`, and `users.external_sub` of never-linked members; **needs migration 039**) | `org_workspaces-backup-<time>-<rnd>.json` first, then counts |
| `diff [--out <file>]` | Notivelo DB read-only + core `GET /v1/orgs/{org}/members?status=all` | per workspace: local/core counts, missing/extra/role/inactive; exit 0 only when the total difference is 0 |
| `restore-mapping --backup <file>` | Notivelo DB | rollback of `load-mapping` (puts both tables back as the backup has them, and unlinks the users that run linked) |

Exit codes: `0` clean, `1` differences/refusals found (dry run not clean, diff ≠ 0, unmapped workspaces), `2` usage or
setup error. Nothing prints a token, a key, an email or a user name.

### The calls (spec §7 N1)

| Workspace | Call | Body |
|---|---|---|
| team (kept id) | `PUT /v1/imports/orgs/{ws id}?on_conflict=update_name` | `{kind:"team", name, source:"notivelo", source_ref:"workspace:<id>", created_at, apps:["notivelo"]}`. Already imported in v1.1 → `exists_same`; renamed since → `updated` (name only; any other provenance or kind stays `409`) |
| personal | `PUT /v1/imports/app-workspaces/notivelo/{ws id}` | `{kind:"personal", owner_sub, name, source_ref:"workspace:<id>"}` → the answer's `org` is the account's personal org id. **Immutable** once real |
| members of team orgs | `PUT /v1/imports/memberships/{ws id}/{sub}` | `{org_role, status:"active", roles, joined_at}`; owner/admin/member 1:1, viewer → guest (= v1.1's `CORE_MEMBERSHIP_ROLE`, core `import/schema.ts`). `roles` = `["notivelo.<Notivelo role>"]` (`--app-roles legacy`, default: exactly what the v1.1 import wrote: `core.app_role_assignments` app `notivelo`, role = the Notivelo role). Without `--on-conflict`: no `on_conflict` parameter |
| pending invites of team orgs | `PUT /v1/imports/invitations/{ws id}/notivelo:<sha256("<ws id>\|<lower-case email>")>` | `{email, org_role, roles:[], invited_by_sub?, expires_at?}`; expired invites are skipped (counted); invites to someone who is **already a member** are dropped (counted). No email is sent until the batch release |

**Memberships: exists_same and conflicts (core-v1.10).** The core answers `exists_same` only when the org role, the
status (`active`) **and the exact set of app roles** all match; anything else is `409 import_conflict` with the core's
current org role and status. The mapping above reproduces v1.1 exactly, so every membership v1.1 wrote is `exists_same`;
a conflict means the membership changed at the core or in Notivelo since. `summary` lists each membership conflict as
`workspace <id>: <core role now> → <role in this plan>` (ids and roles only; `(app roles differ)` when the org role is
the same), so ops and the owner can decide: leave the core as it is, or re-run with **`--on-conflict keep_higher`**
(off by default; memberships only): the higher org role wins, `active` wins, app roles are unioned (result
`updated`). The option goes on the dry run and the real run alike (the real run refuses a dry-run receipt made with
a different setting); it is recorded in the receipt.

**Invitations to existing members.** A pending invite whose email (NFKC, trimmed, lower-case) belongs to a local user who
is already a member of that workspace is **dropped** from the plan and counted (`summary`: `invites_dropped_already_member`,
per workspace `(+n already member, dropped)`): the core's batch release would email them and leave the invitation pending.

`sub` = `users.external_sub`, or `users.id` for a user never linked (flagged `member_not_linked`: that core account
must exist, see prerequisites). Personal workspaces get no member or invitation calls (a personal org has exactly one
member, its owner). Every call carries `Idempotency-Key: notivelo-import:<hash of method, path, body>`, so a re-run
sends the same key; 429 waits for `Retry-After`, 5xx/network errors retry 3 times.

**Dry-run limit and the account probe.** The core runs each import call in its own transaction and rolls a dry run
back per row (HTTP and `core-admin` CLI alike; confirmed for core-v1.10), so in a dry run the members and invites of a team org that does not exist yet (made after the v1.1
import) answer `404`: the receipt counts them as `dry run dependent`, not as errors. Their accounts are still checked:
for each such `sub` (and inviter) the dry run sends one rolled-back personal map
(`PUT /v1/imports/app-workspaces/notivelo/probe:<sub>?dry_run=true`), which answers `422 unknown_account` for a sub
that is not a core account. So "0 unknown_account" in the dry run covers every member.

### Personal classification (spec §1; owner question Q1)

Per user, the personal workspace is the **oldest workspace they created whose only member is that user and which has
no pending invites**; at most one per user; a workspace with other members is never personal. Reasons shown by
`summary`:

| Class | Reason | Meaning |
|---|---|---|
| PERSONAL | `oldest solo workspace its creator made` | the rule |
| TEAM | `has other members` / `solo, but has pending invites` / `solo, but its creator has an older solo workspace` | the rule |
| AMBIGUOUS | `no members at all` | nobody to own it |
| AMBIGUOUS | `solo, creator unknown or deleted` | `created_by` is missing or the deleted-user stand-in |
| AMBIGUOUS | `solo, but its only member did not create it` | handed over |
| AMBIGUOUS | `creator has several oldest solo workspaces with the same created_at` | tie |
| TEAM/PERSONAL | `override --team` / `override --personal` / `override --personal chose another workspace of this user` | operator decision |

Also listed: users with no candidate (they keep an empty core personal org; Notivelo creates their personal workspace
there at N3), workspace warnings (`no_owner`, `member_not_linked`, `id_not_canonical_uuid`, `sub_not_canonical_uuid`).
**Every AMBIGUOUS workspace needs an owner decision**: export again with `--personal <id>` or `--team <id>`. The real
run refuses while any is left (`--allow-ambiguous` imports them as team; use it only on the owner's word).
`--personal` refuses a workspace with other members or pending invites, and two workspaces of one user.

## Prerequisites

1. Core-prod on core-v1.9.1 (P0 imports, P1 batch release); `/v1` on.
2. **Operator import client** registered by UPB in the core's `clients.json` (runbook §17): `core-import`, appId
   `core_ops`, `serviceScopes: ["core:import"]`, `private_key_jwt`, and the core resource with `core:import` in its
   `serviceScopes`. Its key pair stays with the operator (a P-256 PKCS#8 PEM; N0's `scripts/core-key-gen.mjs` makes one
   and prints the public JWK).
3. **New accounts since the v1.1 import** imported first: Homelab makes the file with `export-accounts` (step 1b), UPB
   loads it (`core-admin import … --dry-run --allow-existing`, then real with `--allow-existing`, runbook §17).
   Otherwise the dry run shows `unknown_account`.
4. For `load-mapping` and `diff`: **N0 deployed** (migration 039 applied on prod; the tool checks for
   `org_workspaces.kind`, `org_workspaces.mapped_by` and `core_ignored_orgs` at run time and refuses without them) and
   the `notivelo-core` service client working (`CORE_SERVICE_KEY_FILE`, `CORE_SERVICE_KEY_ID` in the app env; scopes
   `core:orgs.read core:members.read`). `export`, `summary` and `import` work on today's prod schema.
5. Owner (Devon) available to approve the summary between the dry run and the real run.

## Files (names only)

| Where | What |
|---|---|
| CT115 `/opt/noteapp/core-import-tool/` | the tool (`cli.ts` and siblings), from this branch at a pinned commit, mounted read-only at `/app/scripts/core-import` (not in the image yet) |
| CT115 `/opt/noteapp/prod/core-n1/` (owner 1000, 0700), `/work` in the container | `plan.json` (**emails**), `plan-v2.json`… after overrides, `receipts/receipt-dry-run-*.json`, `receipts/receipt-real-*.json`, `backups/org_workspaces-backup-*.json`, `diff.json`, `op-token` or `core-import.key` (only during the run, then deleted) |
| CT115 `/opt/noteapp/prod/core-n1/users.json` (0600, uid 1000) | the account top-up file (**emails, bcrypt hashes**); handed to CT120 `/srv/core/import/users.json` root-to-root, deleted on both hosts after the real core import |
| CT115 `/mnt/noteapp-backups/prod/core-n1-<date>/` | `notivelo-pre-n1.dump` (pg_dump), a copy of the receipts and the `org_workspaces` backup after the run |
| CT120 `/srv/core/import/` (0600) | `core-pre-n1.dump` is ops' choice of place for the core dump; the receipts copied next to the v1.1 and v1.8 receipts (spec §7 N1) |

Delete `plan*.json` after N1's exit criteria are met (it is the only file with emails); keep receipts and backups.

## Steps

All Notivelo commands on CT115 as root, in `/opt/noteapp/prod`, with this shell set up once:

```bash
cd /opt/noteapp/prod
SHA=<commit of feat/core-org-import-n1 named in the hand-over>
mkdir -p /opt/noteapp/core-import-tool
curl -fsSL "https://codeload.github.com/devswartz/NoteApp/tar.gz/$SHA" \
  | tar -xz --strip-components=3 -C /opt/noteapp/core-import-tool "NoteApp-$SHA/scripts/core-import"
ls /opt/noteapp/core-import-tool        # cli.ts core-client.ts db.ts diff.ts files.ts load-mapping.ts plan.ts run.ts summary.ts
mkdir -p core-n1/receipts core-n1/backups && chown -R 1000:1000 core-n1 && chmod 700 core-n1
N1() { docker compose run -T --rm --no-deps -e DATABASE_URL_FILE=/etc/notivelo/pg-prod.url \
  -v /opt/noteapp/core-import-tool:/app/scripts/core-import:ro -v /opt/noteapp/prod/core-n1:/work \
  app node --import tsx scripts/core-import/cli.ts "$@" </dev/null; }
```

(`N1` runs the tool in a one-off container of the running image, with the app's env: `DB_DRIVER`, `PG_SCHEMA`,
`CORE_ISSUER`, `CORE_INTERNAL_URL`. The core URL defaults to `<CORE_ISSUER>/v1` = `https://id.notiveloapp.com/v1`,
reached over `CORE_INTERNAL_URL` with the public Host, as the server does; `--core-url`/`--core-internal` override.)

### 1. Backups (both databases, before any real call)

```bash
BK=/mnt/noteapp-backups/prod/core-n1-$(date +%Y%m%d); mkdir -p $BK
pg_dump -Fc -n notivelo -d "$(head -1 /etc/notivelo/pg-prod.url)" -f $BK/notivelo-pre-n1.dump && ls -l $BK
```
On the core side (ops, as runbook §17 step 1): `pg_dump -Fc core > /srv/core/import/core-pre-n1.dump` on pg-prod (or
wherever the core dumps go; the host's root disk is fine). Both must exist before step 5. Verify every dump with
`pg_restore -l <dump> >/dev/null && echo ok`.

If the backup DAS is offline: write the dumps to CT115's local disk instead (`BK=/opt/noteapp/prod/core-n1/backups`,
root, files 0600), verify them with `pg_restore -l`, and copy them to the DAS when it is back.

**Restore prerequisites** (a restore test passed: Notivelo 74/74 tables, core 38/38). For a real recovery into a fresh
database, create these first, then `pg_restore`:

- Notivelo (productivity) database: the extensions `unaccent`, `citext` and `pg_trgm` (`CREATE EXTENSION IF NOT EXISTS`
  as a superuser in the target database).
- Core database: the roles `app_rt_core` and `app_owner`.

### 1b. Account top-up (before any dry run)

```bash
N1 export-accounts --out /work/users.json
```
Prints counts only, e.g. `users N: with password …, without password …`, `exported M (already linked with sub = id …,
never linked …), skipped K: <reason> n, …` and `never linked (external_sub empty): exported …, skipped …`. Send those
lines to the Notivelo manager. Then the file goes **root-to-root** to CT120 `/srv/core/import/users.json` (uid 1000,
0600), never through chat; UPB runs `core-admin import /run/core/import/users.json --dry-run --allow-existing
--receipt …`, then the same without `--dry-run`, then deletes `users.json` on **both** hosts.

The file is exactly the core's `notivelo-account-import/1` (Church Platform `core/service/src/import/README.md`,
`schema.ts`): `{"workspaces": [], "users": [{user_id, email, bcrypt_hash, display_name, verified: true,
workspace_ids: []}]}`. `user_id` = `users.id` (= `sub`), email normalized as the core does (NFKC, trimmed,
lower-case), `bcrypt_hash` as stored, `display_name` = `users.name` (trimmed, ≤ 200). **Accounts only**: workspaces
and memberships come from the N1 plan (the account import would make every workspace a team org, personal ones
included). Every user is exported; rows already imported in v1.1 answer `exists_same`. Since the core refuses the
whole file on any bad row, rows it would reject are skipped and counted by reason: `deleted_user_placeholder`,
`id_not_canonical_uuid`, `linked_to_other_sub` (external_sub is another id: the account already exists at the core),
`email_not_verified` (the import takes the verified cohort only), `invalid_email`, `duplicate_email` (all rows of the
duplicate), `no_password` (not bcrypt cost 10). A **never-linked member** (`member_not_linked`, sub = users.id) is
exported like everyone else, so the top-up creates their account with `sub = users.id`; if they are counted as
skipped, their N1 memberships will show `unknown_account`: stop and ask.

The last count line is the **sign-in risk** for the switch to Notivelo-ID-only sign-in (`AUTH_MODE=oidc`): `RISK …: n
user(s) get no core account and cannot sign in (<reason> n, …)` counts the never-linked users that are skipped
(unverified email, no bcrypt password, invalid or duplicate email, legacy id). Users with `external_sub` set already
have a core account and are not counted. Report the line as it is; the owner decides (e.g. ask them to verify or
reset before the switch, then top up again).

### Re-running the top-up (before the switch to `AUTH_MODE=oidc`)

Right before the sign-in switch the top-up runs again, so that accounts created since the last one exist at the core.
What the core (Church Platform `core/service/src/import/notivelo.ts`, core-v1.10.1) does with `--allow-existing`:

| Notivelo user | Core answer | Effect |
|---|---|---|
| not at the core yet (created since the last top-up, or never exported) | `created` | account, verified email identifier, bcrypt hash as it is now |
| imported before, password changed in Notivelo since | `exists_same` | **untouched: the core keeps the OLD password.** The importer compares provenance and the email identifier only, never the hash |
| imported before, password already rehashed to Argon2id at a core sign-in | `exists_same` | untouched (correct: the core's password is the newer one) |
| imported before, display name changed | `exists_same` | untouched (a re-run never updates `display_name`) |
| imported before, email at the core differs, or the email belongs to another core account | `conflict` (`import_conflict`) | never overwritten. Notivelo has no email change, so this only follows a change made at the core |

There is no option to update a hash, so **password drift is invisible**: the receipt counts it as `exists_same`.
Notivelo has no password-change timestamp either, so it cannot be counted here. `accounts-receipt` prints
`password_drift` (account problems whose code names the password, for a core that compares hashes) with that caveat;
the gap is a Church Platform question (an option to replace a still-bcrypt hash that differs, never an Argon2id one).
Until then a user who changed their Notivelo password after their import signs in at the core with the old one, or
resets it there.

**Cohort.** The import records one owner attestation per `--cohort` id (default `notivelo-2026-12-08`) with a hash of
the whole user list. A re-run whose list differs (new or removed users) under the same id is refused
(`cohort_changed`): pass a new `--cohort` (e.g. `notivelo-topup-<date>`) with the owner's `--attested-on` and
`--statement`.

Check each core receipt (it holds ids and codes only, so it may be copied next to the plan's receipts):
```bash
N1 accounts-receipt --receipt /work/receipts/core-accounts-dry.json
```
Pass: `CLEAN: completed, 0 conflicts, 0 failed`, `created` ≤ the never-linked exported count, `input users` = the
export's `exported`.

### 2. Export and review the classification

```bash
N1 export --out /work/plan.json
N1 summary --plan /work/plan.json
```
Expect `plan written to /work/plan.json (0600 …)` and a table `class / workspace id / members / invites / name /
reason`. Send the **summary output** (never the plan) to the owner. For each `AMBIGUOUS` line, and any classification
the owner wants changed, export again with overrides into a new file, e.g.:
```bash
N1 export --out /work/plan-v2.json --team <ws id> --personal <ws id>
N1 summary --plan /work/plan-v2.json
```
until `ACTION:` no longer appears. Use the last plan file from here on.

### 3. Operator token

Either (recommended; the tool refreshes it, client_credentials tokens live ≤ 300 s) put the operator's `core-import`
private key at `core-n1/core-import.key` (0600, owner 1000) and add to every core command:
`--key-file /work/core-import.key --client-id core-import --kid <the core-import kid, e.g. core-ops-2026-12>`;
or put a fresh access token (client `core-import`, `resource=https://id.notiveloapp.com/v1`, `scope=core:import`) in
`core-n1/op-token` and add `--token-file /work/op-token` (re-read on every call, so it can be replaced during a run).
The tool never prints either.

### 4. Dry run (no change anywhere)

```bash
N1 import --plan /work/plan.json --receipts /work/receipts --dry-run --key-file /work/core-import.key --client-id core-import --kid <kid>
N1 summary --plan /work/plan.json --receipt /work/receipts/receipt-dry-run-<time>.json
```
Pass: exit 0 and `CLEAN: 0 conflicts, 0 unknown_account, 0 errors`; per kind e.g. `org: exists_same n, created m`,
`personal_map: mapped_existing p`, `membership: exists_same …, dry_run_dependent …`, `account_probe: exists_same …`.
On anything else: `conflict` (an id already used by another source or kind, or a membership with another role),
`unknown_account` (import the account first, prerequisite 3), `error` (status shown): stop, send the summary output to
the Notivelo manager, fix, export again, dry-run again.

**Owner review:** send the dry-run summary (classification + receipt totals) to Devon. The personal maps are
immutable at the core: nothing real happens without the owner's explicit OK on this list.

### 5. Real import (after the owner's OK and both backups)

```bash
N1 import --plan /work/plan.json --receipts /work/receipts --dry-run-receipt /work/receipts/receipt-dry-run-<time>.json \
  --key-file /work/core-import.key --client-id core-import --kid <kid>
N1 summary --plan /work/plan.json --receipt /work/receipts/receipt-real-<time>.json
```
Pass: exit 0, `CLEAN`. Re-running is safe (everything `exists_same`). Then on CT120:
`$DC run --rm core-admin orgs check-owners` → `without_owner: 0`.
Do **not** run `core-admin orgs release` (invitation e-mails) as part of N1: that is the batch release, on the owner's
word (owner question 12).

### 6. Load the mapping (needs N0 / migration 039 on prod)

```bash
N1 load-mapping --plan /work/plan.json --receipt /work/receipts/receipt-real-<time>.json --backup-dir /work/backups
```
Pass: exit 0; `org_workspaces: inserted …, updated …, unchanged …; core_ignored_orgs added <number of personal
workspaces>`; `users (sub = users.id): linked n, already linked …, not confirmed by the receipt 0, conflict 0`; no
`skipped` or `UNMAPPED` lines. **Linking never-linked members:** for each plan member whose sub is their `users.id`,
`load-mapping` sets `users.external_sub = users.id` (and `external_linked_at`), but only when the real receipt
confirms the core account (a membership or personal map of that sub the core accepted) and no other user holds that
sub; otherwise it counts them (`not confirmed` / `conflict`, exit 1) and changes nothing for them. Without the link
their first core sign-in would fall back to email linking. `restore-mapping` unlinks exactly the users that were
unlinked before (listed in the backup). A workspace created after the export is `UNMAPPED`: export, dry-run,
import and load again (idempotent; the earlier ones stay `exists_same`/`unchanged`). Without 039 it refuses with
`migration 039 … is not applied here` and writes nothing.

### 7. Full diff

```bash
N1 diff --out /work/diff.json
```
(defaults to the `notivelo-core` service token from the app env; `--token-file`/`--key-file` override.) Pass: exit 0,
`total difference 0 (CLEAN)`. Every line shows only ids and counts.

### 8. Keep the evidence

```bash
cp -a core-n1/receipts core-n1/backups core-n1/diff.json $BK/
```
Copy the two receipts to CT120 `/srv/core/import/` (0600). Delete `core-n1/core-import.key` / `core-n1/op-token`
now; delete `core-n1/plan*.json` once N1's exit criteria are confirmed.

## Re-sync before the flip (N1 done, still `WORKSPACE_AUTHORITY=local`)

While Notivelo stays in local authority after N1, workspaces and memberships keep changing locally. Right before the
switch the same tool re-syncs them, **after** the account top-up (new members need their core accounts):
`export` (a new plan file; the N1 plan is not needed) → `summary` → `import --dry-run` → `import` (real) →
`load-mapping` → `diff` = 0. Every step is idempotent: what N1 imported answers `exists_same`.

**Classification in a re-sync.** A workspace that `load-mapping` already mapped (`org_workspaces.mapped_by` set) keeps
its class: `kept` → team (`already mapped: kept-id team org`, even if it is solo now), `personal_map` → personal
(`already mapped: personal org`; a core personal map is immutable). Only workspaces without a mapping (created since)
follow the personal rule, and a user whose personal workspace is already mapped gets no second one (`solo, but its
creator's personal workspace is already mapped` → team). `--team` / `--personal` refuse a mapped workspace (`--team` on
a mapped team workspace changes nothing, so the N1 overrides may be passed again). A mapped personal workspace that
now has other members or pending invites is **AMBIGUOUS** (`mapped to a personal org, but now has other members or
pending invites`): a core personal org has exactly one member, so they cannot be imported. The owner decides (remove
them in Notivelo, or move the content to a team workspace); `--allow-ambiguous` keeps it personal (never a kept-id
team org) and its extra members stay out of the core.

**What the import can and cannot change.** New team workspaces → kept-id orgs (`created`); new memberships and pending
invites → `created`; renamed team workspaces → `updated` (`on_conflict=update_name`). A changed membership (role or
app roles) → `409 import_conflict`, listed by `summary` as `workspace <id>: <core role> → <plan role>`:

| Change in Notivelo since N1 | What to do |
|---|---|
| promotion (plan role higher than the core's) | dry run and real run with `--on-conflict keep_higher`: the higher role wins, app roles are unioned (`updated`) |
| demotion (plan role lower) | `keep_higher` keeps the core's higher role (and adds the new app role): **not** a fix. The import has no way to lower a role. A core-side change is needed: the org's owner (or an admin, within the core's rules) changes the role on the core's organization page, or Church Platform does it as an operator change. Then the re-run shows `exists_same` or only an app-role difference |
| member removed | the import never removes: `diff` shows it as `extra`. Same core-side change (remove on the core's organization page) |
| workspace deleted | its org stays at the core (not in `diff`, which walks local workspaces). Close it at the core if wanted |

`keep_higher` is one switch for the whole run: use it only when every listed conflict is a promotion (or an app-role
difference with the same org role); with a demotion among them, fix that at the core first, then dry run again.
`load-mapping` with the new plan and its real receipt inserts the new workspaces and leaves the rest `unchanged`;
`diff` must then be 0 (demotions and removals not yet fixed at the core show up there).

## Rollback

- Core rows stay (harmless while `WORKSPACE_AUTHORITY=local`). A wrong personal map is an operator repair at the core
  (mappings are immutable).
- Notivelo: `N1 restore-mapping --backup /work/backups/org_workspaces-backup-<time>-<rnd>.json` puts `org_workspaces`
  and `core_ignored_orgs` back exactly as before `load-mapping` (one transaction). The `pg_dump` from step 1 is the
  last resort. Restoring it needs the prerequisites under step 1 (extensions, core roles).

## Tests

`tests/core-import.test.ts` (fast suite, SQLite and Postgres jobs): a mocked core (imports with per-call dry run,
idempotent re-runs, `409`/`422` refusals, members listing with paging) and fixtures for solo, shared, pending-invite,
renamed and ambiguous workspaces (tie, creator unknown, solo not creator), overrides, receipts without emails, the
real-run gates, `load-mapping` before/after 039 (and linking never-linked members only when the receipt confirms
them), `restore-mapping`, `diff`, and the CLI's exit codes and output; dropped invites of existing members; the v1.1
role mapping, membership conflicts in `summary` and `--on-conflict keep_higher`; `export-accounts` (the sample's key
sets and the core's validation rules, skip reasons and counts, the sign-in risk line, 0600, no overwrite, nothing
personal on stdout); the re-sync (mapped workspaces keep their class, overrides refused on them, a mapped personal
workspace with new members is ambiguous but stays personal, new workspaces classified, a promotion merged with
`keep_higher`, load-mapping again, diff 0); `accounts-receipt` (clean, conflicts by kind, `password_drift`, refusals with the fix, another
file, counts only).

## Follow-ups

- Ship the tool in the image (`COPY scripts/core-import ./scripts/core-import` in the `Dockerfile`, next to
  `scripts/pg-cutover`); then the `-v …:/app/scripts/core-import:ro` mount in `N1()` can go.
- N2a re-runs export → dry run → import → load-mapping for team workspaces created meanwhile (idempotent).
