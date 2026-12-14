# Microsoft Store updates (Windows)

Notivelo in the Microsoft Store: Store ID **9P4N50QX0D51**, package family name `DevonSwartzentruber.Notivelo_1vp57cdxtr902`.

> **Since 2026-12-08:** only **store releases** (`scripts/release.sh <PR> --store`, `release.yml` with `store=true`) build the
> Store package, and they **commit** the submission automatically (no approval step; followed to PreProcessing, failures in
> the release's results). What's new combines every CHANGELOG section since the last Store submission (`store_since`).
> Ordinary releases build no Store package. See `docs/STORE_RELEASES.md`. The steps below describe the package and the
> draft; the review/approve/commit steps only apply to prepare-only drafts made by hand.

## What happens on a release

When a release rebuilds the Windows app (`release.yml` starts `desktop.yml` on the tag), `desktop.yml` also:

1. **Builds the Store package** (job `windows-store`). It uses the same native source as the installers (rewrite/native until that is
   merged), with `-p:NvStoreBuild=true`: the Partner Center identity, unsigned, because the Store signs it. One `.msix` for x64 and one for arm64.
   The version is the release version plus `.0`, so v1.5.31 becomes **1.5.31.0**. The Store only takes a version higher than the last
   submission (the first one was 1.0.1.0). Artifact: `desktop-windows-store-msix`.
2. **Prepares a new Store submission** (job `microsoft-store`, which runs `microsoft-store.yml` and `scripts/ms-store.py`):
   - clones the last published submission, so pricing, availability and listing text stay as they are;
   - replaces the listing's **desktop screenshots** (every listing language) with `docs/store/screenshots/windows/*.png`, in file
     name order: the old ones are marked PendingDelete, the new ones go in the same upload ZIP (`screenshots/<name>`). PNG,
     1366x768 or larger, at most 10. No folder, or `screenshots=false` on a manual run: the screenshots stay as they are;
   - replaces the old packages with the two new ones;
   - sets **What's new** for every listing language from the release's CHANGELOG.md section. It is the same text as the App Store's
     (`scripts/store-whats-new.mjs`): a `## vX.Y.Z` section in `docs/store/whats-new.md` wins if there is one; otherwise the
     user-facing bullets of CHANGELOG.md are used, cut to the Store's limit of 1500 characters.
   - uploads the two packages (a ZIP) to the submission's upload slot;
   - **does not submit it.** The draft waits for Devon's review and approval.

Before it creates anything, the script checks that the new version is higher than every published package. If not, the job stops and nothing changes.

Pre-release tags (`v1.2.3-beta.1`) do not make a Store package.

## Review, approve, submit

The release only **prepares** the draft. The API must also **commit** it: only the commit reads the uploaded ZIP, processes the
new packages and removes the old ones. Until then Partner Center keeps showing the old packages (e.g. 1.0.1.0).

**Do not press Submit in Partner Center** for an API-prepared draft: that submits it without the uploaded packages (the old
version again).

1. **Devon reviews.** Open [Partner Center](https://partner.microsoft.com/dashboard) > Apps and games > Notivelo. The app shows an
   **update submission in progress**. Check *Store listings > English > What's new in this version* (edits here are fine), pricing
   and availability. The Packages page still lists the old packages; that is expected. To see what the API holds, run
   `gh workflow run microsoft-store.yml -f action=status`: the pending submission lists the new packages as `PendingUpload` and the old
   ones as `PendingDelete`.
2. **Devon approves**, either by saying so in chat (an agent then runs step 3), or by running step 3 directly.
3. **The API commits:**
   ```
   gh workflow run microsoft-store.yml -f action=commit
   ```
   It commits the pending draft as it is (nothing is uploaded again) and follows the status: `CommitStarted`, then `PreProcessing`,
   then `Certification`. If the commit fails, the run prints the errors (`CommitFailed`). The same can be done in one go with
   `-f action=prepare-draft ... -f reuse_pending=true -f commit=true`, which uploads the packages again first.

Certification usually takes a few hours to 3 days. The update reaches users when it is published.

To skip a release in the Store, delete the draft in Partner Center (**Delete** at the bottom of its overview). The next release makes a new one.

## Retrying

All runs are in GitHub > Actions. Nothing here ever submits except the `commit` action or `commit=true`.

| Situation | What to do |
|---|---|
| `windows-store` failed (build) | Re-run the failed jobs of that Desktop run. |
| `microsoft-store` failed, the package was built | Re-run just that job, or run **Microsoft Store** by hand: `gh workflow run microsoft-store.yml -f action=prepare-draft -f run_id=<Desktop run id> -f notes_version=v1.5.31 -f reuse_pending=true` |
| "already has a pending submission" | An earlier draft was never committed. Release runs update that draft themselves (`reuse_pending`). A manual run needs `-f reuse_pending=true`, or delete the draft in Partner Center first. |
| "has status CommitStarted / PreProcessing / Certification" | The last submission is already being processed. Wait until it is published (or cancel it in Partner Center), then run the manual command above. |
| "is not higher than the published" | That version is already in the Store. Make a new release, or build a Store package with a higher version (below). |
| Upload failed half way | Run the manual command with `-f reuse_pending=true`: the same draft gets the packages again. |
| Want to see where things stand | `gh workflow run microsoft-store.yml -f action=status` (read-only: the published and pending submissions, their packages and versions). |

Store package without a release (e.g. a fix for the Store only), from the native source at `<ref>`:

```
gh workflow run desktop.yml --ref main -f native_only=true -f store=true -f version=1.5.31 -f native_ref=rewrite/native
```

This builds the installers as workflow artifacts only (no GitHub release, because `release` is false), builds the Store package 1.5.31.0 and
prepares the Store submission with What's new from CHANGELOG.md `## v1.5.31`. If that section is missing, a generic line is used.

## Submitting automatically (store releases, since 2026-12-08)

Store releases pass `store_commit=true` to `desktop.yml`, which passes `commit: true` here: the submission is prepared and
committed in one go and followed to PreProcessing, with no approval step (Devon decided 2026-12-08: the `--store` flag is the
approval). The review/approve steps above apply only to a prepare-only draft made by hand.

## Credentials

The GitHub Actions secrets `MS_STORE_TENANT_ID`, `MS_STORE_CLIENT_ID`, `MS_STORE_CLIENT_SECRET` and `MS_STORE_APP_ID` hold the
Entra app that has the Manager role in Partner Center (Account settings > User management > Microsoft Entra applications).
They are masked in logs. If the secret expires, the run fails with `AADSTS7000222`: make a new client secret in Entra (App
registrations > Certificates & secrets) and update `MS_STORE_CLIENT_SECRET`.
