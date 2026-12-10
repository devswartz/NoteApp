# Xcode Cloud for the native Apple apps (TestFlight 1.99.x)

TestFlight builds of `apps/apple` (iPad/iPhone and Mac) move from GitHub-hosted macOS runners to Xcode Cloud. The Rust core is
not built on Xcode Cloud: a self-hosted Mac mini builds it once per core change and Xcode Cloud downloads it.

```
push to rewrite/native or main that touches crates/, Cargo.*, notices inputs
  └─ .github/workflows/core-xcframework.yml  (self-hosted Mac mini: [self-hosted, macOS, notivelo-rust])
       builds target/apple/NotiveloCore (crates/nv-core/build-xcframework.sh, all slices)
       uploads <key>.tar.gz + <key>.tar.gz.sha256 to the prerelease "notivelo-core" (keeps the newest 10)

Xcode Cloud build (workflow "iOS TestFlight" or "Mac TestFlight")
  └─ apps/apple/ci_scripts/ci_post_clone.sh
       key = scripts/core-hash.sh for this commit  →  download + checksum → target/apple/NotiveloCore
       (not published yet: wait, poll every 60 s, give up after 45 min with what to do)
       XcodeGen 2.49.0 (pinned binary, SHA-256 checked) → apps/apple/Notivelo.xcodeproj
       version 1.99.<build number>, team from CI_TEAM_ID
  └─ Archive (Release) → TestFlight (Internal Testing Only) → internal group
```

The GitHub workflow `apple-native.yml` is unchanged and keeps building on every rewrite push (and still uploads on
`[testflight]`); see "Build numbers" for what to stop once Xcode Cloud uploads.

## Design choices

**Generated project, not committed.** Xcode Cloud runs `ci_post_clone.sh` straight after the clone and before it resolves
packages or runs `xcodebuild`, and Apple's docs say `ci_scripts` must sit in the same directory as the project
(`apps/apple/ci_scripts` next to `apps/apple/Notivelo.xcodeproj`). So the script generates the project, the same way CocoaPods
projects run `pod install` there. XcodeGen writes shared schemes (`xcshareddata`), which Xcode Cloud needs. The workflow
itself is created once from a locally generated project (step 2 below). If Xcode Cloud ever refuses the repository because the
project is missing (one Tuist user reported "There are no branches available" on Apple's forums, without a resolution), the
least-bad fallback is: commit the generated `apps/apple/Notivelo.xcodeproj` (take it out of `apps/apple/.gitignore`) and leave
`ci_post_clone.sh` as it is. It regenerates the project on every build, so the committed copy only satisfies Xcode Cloud's
checks and a stale copy never ships.

**The core comes prebuilt, keyed by content.** `scripts/core-hash.sh` hashes git's object ids of everything that goes into
the package (`crates/`, `Cargo.toml`, `Cargo.lock`, the toolchain 1.99.1, `scripts/notices.mjs` and its policy/texts,
`apps/apple/project.yml`). It needs only git and shasum, so the Mac mini and Xcode Cloud compute the same key with no Rust. Most
commits do not touch the core, so they reuse a package that is already published: no wait.

**Storage: one prerelease, `notivelo-core`, with assets per key.** It is never marked "latest", so the Mac updater
(`releases/latest/download/latest.json`) and the desktop release flow are unaffected, and there is a single tag instead of one
per build. The tag name does not match any tag trigger (`v*.*.*`, `mobile-v*`). Old packages are pruned (newest 10 kept).
Other options were weaker: Actions artifacts expire and need an API token plus a run lookup; GHCR needs an OCI client on
Xcode Cloud.

**No token needed while the repository is public.** `devswartz/NoteApp` is public, so the script downloads from
`https://github.com/devswartz/NoteApp/releases/download/notivelo-core/...` without auth (not the rate-limited API). If the
repository becomes private, add the token (step 5); the script then goes through the GitHub API.

**Build numbers.** Xcode Cloud always stamps its own build number (`CI_BUILD_NUMBER`) as `CFBundleVersion`. That is an
integer that goes up with every build of the product, and you cannot replace it with `274.531`-style numbers. Its starting point
is App Store Connect's **Next Build Number**. Mac builds must keep going up across versions, and the GitHub uploads are already
at `274.530` and up, so set it to **1000** (step 6). `ci_post_clone.sh` refuses to build below 1000, so a missing setting
costs one failed minute instead of a rejected upload. The version is `1.99.<build number>` (for example `1.99.1000 (1000)`):
always 1.99.x, unique, and above the GitHub uploads (`1.99.5xx`). The iOS and Mac workflows share the counter.
After the first Xcode Cloud **Mac** upload (1000+), GitHub's Mac uploads (`274.x`) will most likely be refused, because Mac
build numbers can't go down. iOS uploads from GitHub still work. So stop using `[testflight]` on GitHub once Xcode Cloud works.

## One-time setup (Devon, on the MacBook)

You need the Admin or App Manager role in the team (step 6 needs it) and Xcode signed in to your Apple ID (Xcode > Settings >
Accounts).

1. **Runner and first core package** (Homelab): the Mac mini runner is registered with labels `self-hosted, macOS,
   notivelo-rust`. Once this branch is merged into `rewrite/native`, `core-xcframework.yml` runs by itself (the merge touches
   its own file). Check that the run is green and that
   https://github.com/devswartz/NoteApp/releases/tag/notivelo-core has a `core-….tar.gz`.
   Hardening for a self-hosted runner on a public repo: GitHub > Settings > Actions > Runner groups: put the runner in a
   group limited to "Selected workflows" = `.github/workflows/core-xcframework.yml` (refs `rewrite/native`, `main`), and keep
   Settings > Actions > General > "Require approval for all external contributors" on. The workflow has no `pull_request`
   trigger, so forks cannot reach the runner.
2. **Generate the project locally** (no Rust needed on the MacBook):
   ```sh
   cd ~/src/NoteApp && git fetch && git switch rewrite/native && git pull
   apps/apple/ci_scripts/ci_post_clone.sh      # downloads the core for HEAD, generates apps/apple/Notivelo.xcodeproj
   open apps/apple/Notivelo.xcodeproj
   ```
   (It replaces any local `target/apple/NotiveloCore`. A signing warning about the team is fine: Xcode Cloud sets it.)
3. **Create the iOS workflow.** Xcode: Integrate > Create Workflow… (or the Report navigator ⌘9 > Cloud > Get Started).
   - Select the product **Notivelo** (the iOS app target), Next.
   - "Grant Access to Your Source Code": click **Grant Access** next to `NoteApp`. The browser opens App Store Connect, then
     GitHub: install the **Xcode Cloud** GitHub App on the `devswartz` account, choose **Only select repositories** >
     `devswartz/NoteApp`, Install. Back in Xcode, it shows the repo as granted. Next.
   - App Store Connect app: pick the existing **Notivelo** (`com.devswartz.notivelo`), not a new one. Complete.
   - In the workflow editor:
     - **General**: Name `iOS TestFlight (1.99.x)`. Project or workspace: `apps/apple/Notivelo.xcodeproj`.
     - **Environment**: Xcode version **Latest Release** (or the same major as GitHub's `xcode-27`), macOS Latest.
       Leave **Clean** unticked (Xcode Cloud then reuses its DerivedData cache, which saves minutes).
     - **Start Conditions**: delete the default "Branch Changes" on `main`. Add **Branch Changes** > Custom branches >
       `testflight/apple`, Files and folders: any, **Auto-cancel builds** on. (For manual-only, add **Manual Start** instead.)
     - **Actions**: remove the default Build/Test actions. Add **Archive** > Platform **iOS**, Scheme **Notivelo**,
       Deployment Preparation **TestFlight (Internal Testing Only)**.
     - **Post-Actions**: + > **TestFlight Internal Testing** > Groups: your internal group (the one the 1.99.x builds go to).
     - Save.
4. **Create the Mac workflow.** In the Report navigator, right-click the iOS workflow > Duplicate Workflow (or Integrate >
   Manage Workflows > +). Name `Mac TestFlight (1.99.x)`. Archive > Platform **macOS**, Scheme **NotiveloMac**, **TestFlight
   (Internal Testing Only)**. Post-action TestFlight Internal Testing, same group. Same start condition, or Manual Start only
   if you want Mac builds less often (saves about half the minutes).
5. **Optional token** (only needed if the repo becomes private, or to be independent of anonymous download limits):
   GitHub > your avatar > Settings > Developer settings > Personal access tokens > **Fine-grained tokens** > Generate new token.
   Name `xcode-cloud-notivelo-core`, Expiration 1 year, Resource owner `devswartz`, Repository access **Only select
   repositories** > `NoteApp`, Permissions > Repository permissions > **Contents: Read-only** (Metadata: Read-only is added by
   itself). Generate and copy it. In each Xcode Cloud workflow: Environment > Environment Variables > + > Name
   `NV_GITHUB_TOKEN`, Value the token, tick **Secret**. Save. (App Store Connect > Xcode Cloud > Manage Workflows also works.)
   Other optional variables: `NV_CORE_WAIT_MINUTES` (default 45), `NV_CORE_POLL_SECONDS` (60).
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

## Day to day

- A TestFlight build = push the commit you want to `testflight/apple` (fast-forward from `rewrite/native`). This replaces the
  `[testflight]` commit tag on GitHub. Pushes to `rewrite/native` alone build nothing on Xcode Cloud.
- If the commit changed the core, push to `testflight/apple` after `core-xcframework.yml` is green for it. Otherwise Xcode
  Cloud waits, and the waiting counts as compute time.
- A commit whose core never went through `rewrite/native` or `main` has no package. The build fails after the wait with
  instructions. Run "Core XCFramework" by hand on that branch (Actions > Core XCFramework > Run workflow; manual runs
  need the workflow on the default branch, `main`).

## Minutes and the 25 h/month budget

Estimates for a cache-warm build (no Rust; not measured yet, so check the first builds' times in App Store Connect > Xcode
Cloud > Builds):

| Step | iOS | Mac (universal) |
|---|---|---|
| Clone (≈170 MB pack) + post-clone (core download ≈ 1 min, XcodeGen, generate) | 2 min | 2 min |
| Archive, Release (app + share extension + widget / universal app) | 5 to 8 min | 6 to 9 min |
| Export, signing, TestFlight upload | 2 to 3 min | 2 to 3 min |
| **Total** | **≈ 10 to 13 min** | **≈ 10 to 14 min** |

A pair (iOS + Mac) is about 25 min. 25 h = 1500 min, so about **60 pairs a month (2 a day)**, or about 120 iOS-only builds. The
first build of each workflow is slower (no DerivedData cache). A wait for a core package adds up to the Mac mini's build
time (incremental: minutes; cold: 15+ min).

Keeping inside the budget:
- Build only on `testflight/apple` (or Manual Start), never on every `rewrite/native` push; leave Auto-cancel on.
- Archive only, no Test action (the GitHub workflow keeps doing the build gate and UI tests for free on pushes).
- Clean unticked, so the DerivedData cache is reused.
- Mac workflow on Manual Start if Mac builds are needed less often than iOS.
- Do not start a build while `core-xcframework.yml` is still running for that core.
- Usage: App Store Connect > Xcode Cloud > Usage (per month, per workflow).

## Troubleshooting

- *"core package … was not published within 45 min"*: see "Day to day". The key a commit needs:
  `scripts/core-hash.sh` (and `--inputs` shows what it is made of).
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
