# The test Mac (buildmac2014) as a self-hosted runner

The test Mac **buildmac2014** (a 2014 Mac running macOS 15 Sequoia through OpenCore Legacy Patcher) runs the **Apple BDD suite**
(XCUITest on the iPad simulator and on the Mac app) for free. TestFlight builds are not gated on any test.

```
push to rewrite/native
 ├─ apple-native.yml  → build + TestFlight on [self-hosted, macOS, notivelo-mac, xcode-26] (no tests; the shipping artifact)
 └─ apple-bdd.yml     → bdd.yml (apple) on [self-hosted, macOS, notivelo-mac, xcode-26]; jobs queue one at a time on the runner
```

> **Since the move to self-hosted only (docs/ci/self-hosted-rewrite.md, 2026-12-15)** there is no GitHub-hosted runner any more:
> every Apple job (TestFlight, checks, BDD, store screenshots, the Mac App Store build, the dev certificate) runs on this Mac with
> Xcode 26.3 (`NV_XCODE_VERSION`), and the Rust core prebuild on `[self-hosted, macOS, notivelo-mac-build]`. Signing jobs use a
> temporary per-job keychain and a temporary App Store Connect key file (scripts/ci/apple-signing.sh). Where this page still says
> "hosted" or "xcode-27", that is history.

**Xcode versions.** This Mac can run at most **Xcode 26.3** (iOS 26 simulators, macOS 15). It now also builds the TestFlight app; the
BDD job builds **its own copy of the app and the UI-test bundles on this Mac with 26.3** (`xcodegen generate`,
`build-for-testing`, then `test-without-building` in the one job, as `bdd.yml` always did). Nothing built by Xcode 27 is used in
a test: an XCUITest runner (and its `.xctestrun`) from a newer Xcode is not supported by an older `xcodebuild`. The app's
deployment targets are iOS 17 / macOS 14, it uses no iOS 27 or macOS 27 API (only `#available` for iOS 17/18/26, macOS 15), and
it is Swift 5 language mode, so it compiles with 26.3 unchanged. DerivedData is per run (`$RUNNER_TEMP/dd-bdd-ios`, `-mac`), so
every BDD build is a cold build (the step timeouts are 90 min).

- A failed scenario, a missing result or a setup failure turns the job red. The job summary lists each failure as
  `ipad · <scenario> — <message>` or `mac · <scenario> — <message>`, plus the pending and known-gap scenarios.
- Manual: Actions → **BDD** → Run workflow, `platforms=apple` (always this Mac; the `runner` input is gone, and the
  `runner:` that callers pass is ignored). There is no hosted fallback: if the Mac is off, Apple jobs wait in the queue.
- Check the Mac: Actions → **Mac runner** → Run workflow → `smoke` (prints `xcodebuild -version`, the simulators, the GUI
  session, sleep settings and disk). `cleanup` frees disk; it also runs every Sunday.
- The same runner also runs other jobs (the Rust core prebuild, Stavro Graphics). The BDD job and the Mac cleanup share the
  concurrency group `apple-bdd-self-hosted-mac`; GitHub also runs only one job at a time on a runner.

The Mac is dedicated to testing, so UI tests may take over the screen at any time. Do not put anything private on it: the repo is
public, so only the **rewrite/native** push and manual runs reach it (never fork pull requests; see "Security" at the end).

## 1. Xcode 26.3

1. Install **Xcode 26.3** (developer.apple.com/download/all; the newest this Mac can run). Put it at `/Applications/Xcode.app`
   (or `Xcode_26.3.app`) and open it once as an admin to accept the licence and install the components.
2. In Terminal as an admin:
   ```sh
   sudo xcode-select -s /Applications/Xcode.app
   sudo xcodebuild -license accept
   sudo xcodebuild -runFirstLaunch
   xcodebuild -version        # Xcode 26.3
   ```
3. Tools: `brew install node@22 jq xcodegen git` (as the user Homebrew belongs to; `devonswartzentruber` needs them on its PATH: put
   `export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH` in `~devonswartzentruber/.zprofile` and in the runner's `.path`/`.env`) and Rust
   (rustup, as `devonswartzentruber`). The workflow's `dtolnay/rust-toolchain` step installs the pinned toolchain itself.

## 2. Simulators (iOS 26)

The suite creates a new **iPad Air 11-inch (M3)** simulator per run (falls back to the M2, iPad (A16), iPad Air (5th generation) device types; scripts/ci/apple-sim.sh, named `nv-<run>-<attempt>-<n>`, deleted at the end) on the newest installed iOS runtime, plus the Mac app.

1. Xcode → Settings → **Components** → download the **iOS 26** simulator runtime, or `xcodebuild -downloadPlatform iOS`.
2. Check: `xcrun simctl list devices available | grep iPad`. Simulators belong to the user, so do this **as `devonswartzentruber`**
   (`sudo -u devonswartzentruber -H …`, or in its GUI session). If no iPad Air 11-inch (M3) is listed, any iPad will be used; to add it:
   `xcrun simctl create "iPad Air 11-inch (M3)" "iPad Air 11-inch (M3)"`.
3. Boot one once by hand (`xcrun simctl boot <udid>`, then `xcrun simctl shutdown all`) so the first CI boot is not the first.
   An old 2014 Mac boots a simulator slowly; the workflow waits up to 3 minutes.

## 3. The runner: buildmac2014-ui (a LaunchAgent in Devon's own session)

Two runners live on this Mac:

| Runner | How it runs | Labels | Used for |
|---|---|---|---|
| `buildmac2014` | LaunchDaemon `com.github.runner.buildmac2014`, user `ghrunner` | its own | the Rust core prebuild; unchanged |
| **`buildmac2014-ui`** | **LaunchAgent in the GUI session of the auto-login user `devonswartzentruber`** | `self-hosted`, `macOS`, `notivelo-mac`, `xcode-26` | Apple BDD (XCUITest), the smoke test, the cleanup |

The BDD workflows ask for `[self-hosted, macOS, notivelo-mac, xcode-26]`, so only `buildmac2014-ui` takes them. Homelab sets the
runner up; to do it or redo it yourself:

- Settings → Actions → Runners → **New self-hosted runner** → macOS: the page shows the download commands and a **token**
  (expires in about an hour; **never paste it into the repo, a chat or a report**), then in the user's own Terminal:
  `./config.sh --url https://github.com/devswartz/NoteApp --token <TOKEN> --name buildmac2014-ui --labels notivelo-mac,xcode-26 --unattended`
  (`self-hosted` and `macOS` are added by themselves).
- Do **not** run `sudo ./svc.sh install` (that is a LaunchDaemon). As the user, without sudo, `./svc.sh install && ./svc.sh start`
  makes a **LaunchAgent** (`~/Library/LaunchAgents/actions.runner.*.plist`), which is what we want.

## 4. Why a LaunchAgent in a logged-in session (what XCUITest needs)

XCUITest needs a **logged-in GUI (Aqua) session of the user that runs the tests**, unlocked and awake: UI automation talks to the
window server and the accessibility daemon, and the iOS simulator needs the session's window server too. A LaunchDaemon (like
the `ghrunner` one) has no GUI session, so tests fail with "not authorized for UI automation", "Failed to initialize for UI
testing", or hang at start. Hence:

1. **Auto-login** as `devonswartzentruber`: System Settings → Users & Groups → Automatically log in as (FileVault must be off,
   else it is greyed out; OCLP Macs normally have it off). After a reboot or power cut the session, and with it the agent, returns.
2. The runner is a **LaunchAgent** (`LimitLoadToSessionType = Aqua` in its plist, `RunAtLoad`, `KeepAlive`), loaded in
   `gui/<uid>`. Check: `launchctl print gui/$(id -u)/actions.runner.*` and `ls ~/Library/LaunchAgents | grep runner`.
3. Reboot once and confirm: the desktop appears without a password, the runner is **Idle** in GitHub, and the **Mac runner →
   smoke** workflow prints the console user equal to the runner's user (it fails when they differ).
4. Devon's own use of the account is fine, but while a BDD run is going the screen is used by UI tests: do not touch the mouse
   or keyboard, and do not lock the screen.

## Security (required: the Mac holds personal data and the App Store Connect key; the repo is public)

Anything that runs on `notivelo-mac` is code from this repo running as Devon in his session. Rules for every job with
`runs-on` containing `notivelo-mac` (the BDD apple job, `mac-runner.yml`):

1. **Triggers: only `push` (to `rewrite/native`, `main`) and `workflow_dispatch`** (and `schedule` for the cleanup). Never
   `pull_request` or `pull_request_target`, in the workflow itself or in a workflow that calls `bdd.yml` with `runner: self`.
2. **Job guard:** `if: github.repository == 'devswartz/NoteApp' && github.event_name != 'pull_request'`. A fork or a PR event skips the job.
3. **No untrusted refs.** Only check out refs of this repo (`native_ref`, `features_ref` are branch/tag/SHA names of this repo;
   a dispatch needs write access). Never check out a PR head or a fork.
4. **Secrets only where needed.** BDD: `permissions: contents read`, no `secrets:` into `bdd.yml` (the BDD apps build with
   `CODE_SIGNING_ALLOWED=NO`). The signing jobs (apple-native, mac-app-store, apple-dev-cert, store-screenshots upload) get the
   certificate and the App Store Connect key only through scripts/ci/apple-signing.sh: a temporary keychain and key file under
   `$RUNNER_TEMP`, deleted in an `if: always()` step. Checkouts use `persist-credentials: false`.
5. **Clean the workspace after each run:** the last step of the apple job (`Clean the workspace`, `if: always()`) empties
   `$GITHUB_WORKSPACE`; the simulators are shut down and the scheduled `cleanup` removes the DerivedData folders. Results leave
   only as the `bdd-apple` artifact.
6. Settings → Actions → General: "Fork pull request workflows from outside collaborators" = **Require approval for all outside
   collaborators**; keep the runner's labels private to this repo (do not register it at the organisation or for other repos).
7. Keep nothing of Devon's private data in the repo folders the tests can read; the UI tests run in his account, so run them
   only from commits Devon pushed himself.

## 5. Never sleep, never lock

```sh
sudo pmset -a sleep 0 disksleep 0 displaysleep 0 powernap 0 standby 0 autopoweroff 0 womp 1 autorestart 1
pmset -g          # sleep 0, displaysleep 0, autorestart 1
```

- `autorestart 1` powers the Mac back on after a power cut (and auto-login, section 4, brings the runner back).
- System Settings → **Energy** (Battery on a laptop): "Prevent automatic sleeping on power adapter when the display is off" **on**,
  "Wake for network access" **on**, "Start up automatically after a power failure" **on**. A laptop: keep the lid open, or use
  `sudo pmset -a disablesleep 1`, and keep it on its charger.
- The smoke test prints `pmset -g` so you can see these values from GitHub.

**Screen saver and lock off:**

- System Settings → **Lock Screen** → "Start Screen Saver when inactive": **Never**; "Turn display off on power adapter when
  inactive": **Never**; "Require password after screen saver…": **Never**.
- Screen Saver (System Settings → Screen Saver): Never. Also turn off Hot Corners that lock or sleep, and turn on
  Displays → Advanced → "Prevent automatic sleeping on power adapter when the display is off".
- No screen lock shortcut: Keyboard Shortcuts → none. Turn **Siri**, notifications and software-update prompts to quiet
  (Focus → Do Not Disturb always on) so no dialog covers the UI tests. System Settings → General → Software Update →
  turn **off** automatic macOS installs (update by hand, then re-run the smoke test).

## 6. Permissions (one time, by hand, on the Mac itself)

macOS shows these prompts only to a person at the screen, so do this once while sitting at the Mac (or over Screen Sharing)
logged in as `devonswartzentruber`. After that CI runs without a prompt.

1. **Developer mode for UI automation:** as an admin: `sudo DevToolsSecurity -enable` and `sudo dseditgroup -o edit -a devonswartzentruber -t user _developer`.
2. **Accessibility** (System Settings → Privacy & Security → Accessibility): add and enable
   - **Xcode**,
   - **Terminal** (or the app that started the runner),
   - the UI test runner **NotiveloMacBddTests-Runner** (it appears here after step 4 below; enable it),
   - the runner itself: `the runner folder's `bin/Runner.Listener`` (use "+" then ⌘⇧G to type the path), and `/bin/bash`,
     `/usr/bin/xcodebuild` if you want to be safe.
3. **Automation** (Privacy & Security → Automation): allow the runner/Terminal to control **System Events** and **Xcode** when asked.
4. **Grant by running the suite once by hand** in Terminal (the prompts appear while a person watches):
   ```sh
   git clone https://github.com/<owner>/<repo>.git ~/nv-first-run && cd ~/nv-first-run/apps/apple   # branch rewrite/native
   xcodegen generate
   xcodebuild test -project Notivelo.xcodeproj -scheme NotiveloMacBdd -destination platform=macOS CODE_SIGNING_ALLOWED=NO
   ```
   (It may fail for lack of the generated scenarios; that is fine. You want the macOS dialogs "… would like to control this
   computer using accessibility features" and "Enable UI Automation": click **Allow** / enter the account's password.)
   Then run `xcrun simctl boot` of an iPad once and let Xcode's "Enable Developer Mode" / "Enable UI Automation" prompts finish.
5. **Screen Recording** (Privacy & Security → Screen & System Audio Recording): allow **Xcode** and the **test runner**
   (screenshots in failure artifacts need it).
6. Re-run the **Mac runner → smoke** workflow, then **BDD → platforms=apple, suite=smoke, runner=self**. If the Mac column says
   "setup failed: not authorized for UI automation", a permission above is missing: add it and re-run.

A Mac OS major update or an Xcode update can reset these; if the Mac column turns to "setup failed" after one, repeat step 2–4.

## 7. Disk cleanup

- **Per run:** the BDD apple job shuts the simulators down at the end and keeps `dd-bdd-ios`/`dd-bdd-mac` for incremental builds (the weekly cleanup removes them).
- **Weekly:** workflow **Mac runner** (`.github/workflows/mac-runner.yml`) runs `scripts/ci/mac-runner-cleanup.sh` every Sunday
  04:17 (and on demand: `command=cleanup`): removes DerivedData, Archives, unavailable simulators, simulator caches, the runner's
  old logs and `brew cleanup`. It uses the same concurrency group as the BDD job, so it never runs under a suite. (Scheduled
  workflows run from the default branch, so the weekly job starts once `mac-runner.yml` is on `main`; until then run it by hand.)
- **By hand:** `bash scripts/ci/mac-runner-cleanup.sh`. Also now and then: Xcode → Settings → Components → delete simulator
  runtimes you no longer use; `xcrun simctl delete unavailable`.
- Keep at least 50 GB free; the smoke test prints the free space.

## 8. Confirm

1. GitHub → Settings → Actions → Runners: **notivelo-mac** shows **Idle**.
2. Actions → **Mac runner** → Run workflow → `smoke`. Expect green, `xcodebuild -version` equal to the hosted one, an iPad Air
   11-inch device type in the simulator list and "console user" equal to devonswartzentruber.
3. Actions → **BDD** → Run workflow → `platforms=apple`, `suite=smoke`.
4. Push to `rewrite/native`: TestFlight (`apple-native.yml`) and **Apple BDD (test Mac)** start side by side.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Runner offline | The `devonswartzentruber` is not logged in (reboot → auto-login), or `./svc.sh status`; `./svc.sh start` |
| "not authorized for UI automation", Mac column "setup failed" | Section 6 (Accessibility / Automation / DevToolsSecurity) |
| UI tests hang at start | The screen is locked or asleep: section 5; or a dialog covers the screen (take a screenshot with Screen Sharing) |
| "no iPad simulator" | Section 2: install the iOS runtime, create the iPad |
| Disk full | Section 7 `cleanup` |
| Mac off for a while | Apple jobs wait in the queue (no hosted fallback); Xcode Cloud can still build TestFlight |
