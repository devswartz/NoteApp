# Xcode Cloud for the native Apple apps (TestFlight 1.99.x)

TestFlight builds of `apps/apple` (iPad/iPhone and Mac) move from GitHub-hosted macOS runners to Xcode Cloud. The Rust core is
not built on Xcode Cloud: the self-hosted Mac mini builds it once per core change and publishes it in a separate **private**
repo, `devswartz/apple-artifacts`. Xcode Cloud downloads it from there with a token.

```
devswartz/apple-artifacts (private; the self-hosted runners are registered here, not on NoteApp)
  └─ .github/workflows/notivelo-core.yml  (Mac mini: [self-hosted, macOS, notivelo-rust])
       source copy: NoteApp ci/apple-artifacts/.github/workflows/notivelo-core.yml
       starts: every 30 min (heads of NoteApp rewrite/native, then main; one missing key built per scheduled run), by hand, or dispatched (ref/sha)
       checks out devswartz/NoteApp at the commit (secret NOTEAPP_READ_TOKEN once NoteApp is private)
       key = scripts/core-hash.sh; already published → done
       builds target/apple/NotiveloCore (crates/nv-core/build-xcframework.sh, all slices, macOS arm64 + x86_64)
       uploads <key>.tar.xz (xz -T0 -6), then <key>.tar.xz.sha256, to its prerelease "notivelo-core" (keeps the newest 10)

Xcode Cloud build (workflow "iOS TestFlight" or "Mac TestFlight"; secret env NV_GITHUB_TOKEN)
  └─ apps/apple/ci_scripts/ci_post_clone.sh
       key = scripts/core-hash.sh for this commit → download through the GitHub API + checksum → target/apple/NotiveloCore
       (not published yet: ask apple-artifacts to build it if the token may, poll every 60 s, give up after 45 min)
       XcodeGen 2.49.0 (pinned binary, SHA-256 checked) → apps/apple/Notivelo.xcodeproj
       version 1.99.<build number>, team from CI_TEAM_ID
  └─ Archive (Release) → TestFlight (Internal Testing Only) → internal group
```

The GitHub workflow `apple-native.yml` is unchanged by this branch. It still builds on every `rewrite/**` push on hosted
macOS (`xcode-27`) and uploads on `[testflight]`; that has to stop before NoteApp goes private (docs/ci/zero-minutes-plan.md,
and "Build numbers" below).

## Design choices

**Generated project, not committed.** Xcode Cloud runs `ci_post_clone.sh` straight after the clone and before it resolves
packages or runs `xcodebuild`, and Apple's docs say `ci_scripts` must sit in the same directory as the project
(`apps/apple/ci_scripts` next to `apps/apple/Notivelo.xcodeproj`). So the script generates the project, the same way CocoaPods
projects run `pod install` there. XcodeGen writes shared schemes (`xcshareddata`), which Xcode Cloud needs. The workflow
itself is created once from a locally generated project (step 3 below). If Xcode Cloud ever refuses the repository because the
project is missing (one Tuist user reported "There are no branches available" on Apple's forums, without a resolution), the
least-bad fallback is: commit the generated `apps/apple/Notivelo.xcodeproj` (take it out of `apps/apple/.gitignore`) and leave
`ci_post_clone.sh` as it is. It regenerates the project on every build, so the committed copy only satisfies Xcode Cloud's
checks and a stale copy never ships.

**The core comes prebuilt, keyed by content.** `scripts/core-hash.sh` hashes git's object ids of everything that goes into
the package (`crates/`, `Cargo.toml`, `Cargo.lock`, the toolchain 1.99.1, `scripts/notices.mjs` and its policy/texts,
`apps/apple/project.yml`). It needs only git and shasum, so the Mac mini and Xcode Cloud compute the same key with no Rust. Most
commits do not touch the core, so they reuse a package that is already published: no wait.

**A separate private repo for the packages and the runners.** `devswartz/apple-artifacts` holds the build workflow, the
prerelease `notivelo-core` with the packages, and the self-hosted runners (`buildmac2014`: `self-hosted, macOS,
notivelo-rust`; `gh-runner-ct127`: `self-hosted, linux, notivelo-linux`). A self-hosted runner on a private repo cannot be
reached by fork pull requests, so it does not matter whether NoteApp is public or private. NoteApp has no workflow for the
core any more (`core-xcframework.yml` was removed). The workflow publishes with apple-artifacts' own `GITHUB_TOKEN` only; it
reads NoteApp anonymously while NoteApp is public, and with the secret `NOTEAPP_READ_TOKEN` after that.

**Storage: one prerelease, `notivelo-core`, with assets per key.** A single tag instead of one per build; never "latest"
(nothing else in apple-artifacts looks at it). The `.sha256` is uploaded after the archive, so once Xcode Cloud sees it the
archive is complete. Old packages are pruned (newest 10 kept). Other options were weaker: Actions artifacts expire and need a
run lookup; GHCR needs an OCI client on Xcode Cloud.

**When a package is built.** Every 30 minutes the workflow builds any missing key for the current heads of NoteApp's
`rewrite/native` and `main` (a no-op in seconds when nothing changed; the Mac mini stays idle otherwise). Any other commit is
built on request: by hand (Actions > NotiveloCore package > Run workflow, `sha`), or by `ci_post_clone.sh` itself when the
package is missing and the token may start workflows in apple-artifacts (step 5, optional permission). It asks again every
15 min while it waits, because GitHub keeps only one queued run per concurrency group.

**Build numbers.** Xcode Cloud always stamps its own build number (`CI_BUILD_NUMBER`) as `CFBundleVersion`. That is an
integer that goes up with every build of the product, and you cannot replace it with `274.531`-style numbers. Its starting point
is App Store Connect's **Next Build Number**. Mac builds must keep going up across versions, and the GitHub uploads are already
at `274.530` and up, so set it to **1000** (step 6). `ci_post_clone.sh` refuses to build below 1000, so a missing setting
costs one failed minute instead of a rejected upload. The version is `1.99.<build number>` (for example `1.99.1000 (1000)`):
always 1.99.x, unique, and above the GitHub uploads (`1.99.5xx`). The iOS and Mac workflows share the counter.
After the first Xcode Cloud **Mac** upload (1000+), GitHub's Mac uploads (`274.x`) will most likely be refused, because Mac
build numbers can't go down. iOS uploads from GitHub still work. So stop using `[testflight]` on GitHub once Xcode Cloud works.

## One-time setup (Devon)

You need the Admin or App Manager role in the team (step 6 needs it) and, on the MacBook, Xcode signed in to your Apple ID
(Xcode > Settings > Accounts).

1. **apple-artifacts and the first core package** (Homelab manager): the private repo `devswartz/apple-artifacts` exists, the
   Mac mini runner (`self-hosted, macOS, notivelo-rust`) is registered on it, and
   `.github/workflows/notivelo-core.yml` is a copy of NoteApp's `ci/apple-artifacts/.github/workflows/notivelo-core.yml` on
   its default branch `main` (scheduled runs and the dispatch from Xcode Cloud use the file there). Start it once by hand
   (apple-artifacts > Actions > NotiveloCore package > Run workflow, ref `rewrite/native`) and check that the run is green and
   that the release `notivelo-core` has a `core-….tar.gz` and `.sha256`.
   apple-artifacts > Settings > Actions > General > Workflow permissions: **Read and write permissions** (the workflow asks
   for `contents: write` itself, so read-only default plus that also works).
   Once NoteApp is private: add the secret `NOTEAPP_READ_TOKEN` in apple-artifacts > Settings > Secrets and variables >
   Actions: a fine-grained token, owner `devswartz`, only `devswartz/NoteApp`, **Contents: Read-only**.
2. **The token for Xcode Cloud, `NV_GITHUB_TOKEN`** (do this before step 3, you need it locally too):
   GitHub > your avatar > Settings > Developer settings > Personal access tokens > **Fine-grained tokens** > Generate new token.
   - Token name `NV_GITHUB_TOKEN` (description "Xcode Cloud: NotiveloCore download"), Expiration 1 year (set a reminder).
   - Resource owner `devswartz`. Repository access **Only select repositories** > `devswartz/apple-artifacts` (and, once
     NoteApp is private, also `devswartz/NoteApp`).
   - Repository permissions:
     - **Contents: Read-only** (required: downloads the package; Metadata: Read-only is added by itself).
     - **Actions: Read and write** (optional: lets a build ask apple-artifacts to build a missing core at once instead of at
       the next half-hourly run, and for commits that are not the head of `rewrite/native` or `main`). It also allows
       cancelling and re-running apple-artifacts' workflow runs, nothing more. NoteApp needs no Actions permission; leave it
       out if you prefer, the script then just waits.
   - Generate and copy it (it is shown once).
3. **Generate the project locally** (no Rust needed on the MacBook; the script uses `NV_GITHUB_TOKEN` or else `gh auth token`):
   ```sh
   cd ~/src/NoteApp && git fetch && git switch rewrite/native && git pull
   NV_GITHUB_TOKEN=<the token> apps/apple/ci_scripts/ci_post_clone.sh   # downloads the core, generates the project
   open apps/apple/Notivelo.xcodeproj
   ```
   (It replaces any local `target/apple/NotiveloCore`. A signing warning about the team is fine: Xcode Cloud sets it.)
4. **Create the iOS workflow.** Xcode: Integrate > Create Workflow… (or the Report navigator ⌘9 > Cloud > Get Started).
   - Select the product **Notivelo** (the iOS app target), Next.
   - "Grant Access to Your Source Code": click **Grant Access** next to `NoteApp`. The browser opens App Store Connect, then
     GitHub: install the **Xcode Cloud** GitHub App on the `devswartz` account, choose **Only select repositories** >
     `devswartz/NoteApp`, Install. (apple-artifacts is not needed there: it is reached with the token.) Back in Xcode, it shows
     the repo as granted. Next.
   - App Store Connect app: pick the existing **Notivelo** (`com.devswartz.notivelo`), not a new one. Complete.
   - In the workflow editor:
     - **General**: Name `iOS TestFlight (1.99.x)`. Project or workspace: `apps/apple/Notivelo.xcodeproj`.
     - **Environment**: Xcode version **Latest Release** (or the same major as GitHub's `xcode-27`), macOS Latest.
       Leave **Clean** unticked (Xcode Cloud then reuses its DerivedData cache, which saves minutes).
       **Environment Variables** > + > Name `NV_GITHUB_TOKEN`, Value the token from step 2, tick **Secret**.
       Optional: `NV_CORE_WAIT_MINUTES` (default 45), `NV_CORE_POLL_SECONDS` (60), `NV_CORE_DISPATCH` = `0` to never ask
       apple-artifacts to build.
     - **Start Conditions** (TestFlight on request, no per-push builds): delete the default "Branch Changes" on `main`. Add
       **Branch Changes** > Custom branches > `testflight/apple`, Files and folders: any, **Auto-cancel builds** on. Add
       **Tag Changes** > Custom tags > "Tags beginning with" `testflight-apple/` (optional, for a build of an exact commit without moving the
       branch). Optional nightly: **Schedule** > Daily, a night hour, branch `rewrite/native` (each one costs a build, about
       12 min, even when nothing changed; leave it out if you only want builds on request).
     - **Actions**: remove the default Build/Test actions. Add **Archive** > Platform **iOS**, Scheme **Notivelo**,
       Deployment Preparation **TestFlight (Internal Testing Only)**.
     - **Post-Actions**: + > **TestFlight Internal Testing** > Groups: your internal group (the one the 1.99.x builds go to).
     - Save.
5. **Create the Mac workflow.** In the Report navigator, right-click the iOS workflow > Duplicate Workflow (or Integrate >
   Manage Workflows > +). Name `Mac TestFlight (1.99.x)`. Archive > Platform **macOS**, Scheme **NotiveloMac**, **TestFlight
   (Internal Testing Only)**. Post-action TestFlight Internal Testing, same group. Check that the duplicate still has
   **`NV_GITHUB_TOKEN` (Secret)** under Environment Variables; if not, add it as in step 4. Same start conditions, or only
   the branch/tag (no nightly) if you want Mac builds less often (saves about half the minutes). The Mac app stays universal
   (arm64 + x86_64; the core package is checked for both).
   (Both workflows can also be edited in App Store Connect > Apps > Notivelo > Xcode Cloud > Manage Workflows.)
6. **Next Build Number = 1000**: App Store Connect > Apps > Notivelo > **Xcode Cloud** tab > **Settings** > **Build Number** >
   Edit next to Next Build Number > `1000` > Save. Do this before the first build (a build below 1000 stops itself in the
   post-clone step).
7. **First build**: push the current `rewrite/native` to the trigger branch, or Start Build by hand (Report navigator >
   Cloud > workflow > Start Build > branch `rewrite/native`):
   ```sh
   git push origin origin/rewrite/native:refs/heads/testflight/apple
   ```
   Watch the "Post-Clone" log: `core package core-… ready`, `version 1.99.1000 (1000)`. The build appears in TestFlight
   for the internal group after Apple's processing (10 to 30 min).
8. **When NoteApp goes private**: edit the token from step 2 (Settings > Developer settings > Fine-grained tokens > the
   token > Edit) and add `devswartz/NoteApp` with Contents: Read-only (Xcode Cloud's clone uses its GitHub App, not this
   token, but nothing else changes), and add `NOTEAPP_READ_TOKEN` to apple-artifacts (step 1). In GitHub > Settings >
   Applications > Xcode Cloud > Configure, check that `NoteApp` is still selected.

## Day to day

- A TestFlight build = push the commit you want to `testflight/apple` (fast-forward from `rewrite/native`), or a tag
  `testflight-apple/<anything>`, or Start Build by hand. This replaces the `[testflight]` commit tag on GitHub. Pushes to
  `rewrite/native` alone build nothing on Xcode Cloud (apart from the optional nightly).
- If the commit changed the core, its package is built within 30 min if it is the head of `rewrite/native` or `main`, or at
  once if the token has the Actions permission. Xcode Cloud waits for it in the meantime, and waiting counts as compute time,
  so for a core change it is cheaper to start the TestFlight build after apple-artifacts' run is green.
- A commit that is not a head of `rewrite/native`/`main`, with a token without the Actions permission: run apple-artifacts >
  Actions > NotiveloCore package > Run workflow with its full `sha`, then build.

## Minutes and the 25 h/month budget

Estimates for a cache-warm build (no Rust; not measured yet, so check the first builds' times in App Store Connect > Xcode
Cloud > Builds):

| Step | iOS | Mac (universal) |
|---|---|---|
| Clone (≈170 MB pack) + post-clone (core download ≈ 1 min, XcodeGen, generate) | 2 min | 2 min |
| Archive, Release (app + share extension + widget / universal app) | 5 to 8 min | 6 to 9 min |
| Export, signing, TestFlight upload | 2 to 3 min | 2 to 3 min |
| **Total** | **≈ 10 to 13 min** | **≈ 10 to 14 min** |

A pair (iOS + Mac) is about 25 min. 25 h = 1500 min, so about **60 pairs a month (2 a day)**, or about 120 iOS-only builds. A
nightly pair alone is about 750 min a month, half the budget. The first build of each workflow is slower (no DerivedData
cache). A wait for a core package adds up to the Mac mini's build time (incremental: minutes; cold: 15+ min).

Keeping inside the budget:
- Build only on `testflight/apple`, a `testflight-apple/*` tag or by hand; never on every `rewrite/native` push; leave
  Auto-cancel on. Nightly only if you want it, and then perhaps iOS only.
- Archive only, no Test action.
- Clean unticked, so the DerivedData cache is reused.
- Do not start a build while apple-artifacts is still building that core.
- Usage: App Store Connect > Xcode Cloud > Usage (per month, per workflow).

## Troubleshooting

- *"NV_GITHUB_TOKEN is not set"*, *"was refused (401)"*, *"cannot see devswartz/apple-artifacts"*: step 2 and the
  Environment Variables in steps 4 and 5 (the token expired, or it lacks the repo).
- *"core package … was not published within 45 min"*: is the Mac mini runner online (apple-artifacts > Settings > Actions >
  Runners) and the last NotiveloCore package run green? See "Day to day". The key a commit needs: `scripts/core-hash.sh`
  (and `--inputs` shows what it is made of).
- *"the token may not start notivelo-core.yml"* in the log: the token has no Actions: Read and write on apple-artifacts. Not
  an error; it waits for the scheduled run.
- *"build number … is below 1000"*: step 6.
- *"a resolved file is required when automatic dependency resolution is disabled"*: Xcode Cloud never resolves packages
  automatically. The project has only the local package `NotiveloCore`, so no `Package.resolved` is expected. If a remote Swift
  package is ever added to `project.yml`, commit the `Package.resolved` it produces and copy it into the generated project in
  `ci_post_clone.sh`.
- *Signing*: Xcode Cloud signs with cloud-managed certificates for the product's team (`CI_TEAM_ID`, written into the project
  by the script). The entitlements (App Group, push, associated domains, sandbox) are the same ones the GitHub workflow uses.
- *Xcode version mismatch*: the core is built with the Mac mini's Xcode (26.3). It is a set of static C libraries plus Swift
  source, so a newer Xcode on Xcode Cloud links it fine. Bump `FORMAT` in `scripts/core-hash.sh` to force a rebuild of
  every package if that ever changes.
- *Changing the build workflow*: edit `ci/apple-artifacts/.github/workflows/notivelo-core.yml` in NoteApp, then copy it to
  apple-artifacts' `.github/workflows/` on `main`. The two must agree on the tag `notivelo-core` and the asset names.
