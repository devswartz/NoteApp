# The test Mac as a self-hosted runner

Devon's spare Mac, used only for testing, runs the **Apple BDD suite** (XCUITest on the iPad simulator and on the Mac app) for
free. TestFlight builds stay on the hosted `xcode-27` runner and are not gated on any test.

```
push to rewrite/native
 ├─ apple-native.yml  → build + TestFlight on xcode-27 (fast, no tests)
 └─ apple-bdd.yml     → bdd.yml (apple) on [self-hosted, macOS, notivelo-mac]; runs queue one at a time
```

- A failed scenario, a missing result or a setup failure turns the job red. The job summary lists each failure as
  `ipad · <scenario> — <message>` or `mac · <scenario> — <message>`, plus the pending and known-gap scenarios.
- Manual: Actions → **BDD** → Run workflow, `platforms=apple`, `runner=self` (this Mac, free) or `runner=hosted` (GitHub's
  `xcode-27`, billed minutes; the fallback if the Mac is off or broken). Release workflows that call `bdd.yml` keep `hosted`.
- Check the Mac: Actions → **Mac runner** → Run workflow → `smoke` (prints `xcodebuild -version`, the simulators, the GUI
  session, sleep settings and disk). `cleanup` frees disk; it also runs every Sunday.

The Mac is dedicated to testing, so UI tests may take over the screen at any time. Do not use it for anything else while it is
registered, and do not put anything private on it: the repo is public, so only the **rewrite/native** push and your own manual
runs reach it (never fork pull requests; see "Security" at the end).

About 10 minutes of your time (the downloads run in the background).

## 1. Xcode (same as the hosted runner: xcode-27)

1. Install the newest **non-beta Xcode** that `xcode-27` has (the workflow picks the newest `/Applications/Xcode_*.app` on
   hosted; here you select it once). Download from developer.apple.com/download/all or the App Store.
2. Open it once, accept the licence and let it install the extra components.
3. In Terminal:
   ```sh
   sudo xcode-select -s /Applications/Xcode.app      # or the Xcode_NN.app you installed
   sudo xcodebuild -license accept
   sudo xcodebuild -runFirstLaunch
   xcodebuild -version                                # compare with the "Select the newest Xcode" step of a hosted run
   ```
4. Tools the workflow needs: `brew install node@22 jq xcodegen git` and Rust (`curl https://sh.rustup.rs -sSf | sh`). If Homebrew
   is missing, install it from brew.sh first. (`dtolnay/rust-toolchain` installs the pinned toolchain itself.)

## 2. Simulators

The suite uses an **iPad Air 11-inch (M3)** (falls back to M2, iPad (A16), then any iPad) on an iOS runtime, plus the Mac app.

1. Xcode → Settings → **Components** (or Platforms) → download the **iOS** simulator runtime that matches the SDK.
   Or: `xcodebuild -downloadPlatform iOS`.
2. Check: `xcrun simctl list devices available | grep iPad` must list an iPad Air 11-inch (M3). If it does not:
   `xcrun simctl create "iPad Air 11-inch (M3)" "iPad Air 11-inch (M3)"` (the runtime is picked automatically).
3. Boot one once by hand (`xcrun simctl boot <udid>`, then `xcrun simctl shutdown all`) so the first CI boot is not the first.

## 3. Download and configure actions-runner

Use a normal admin account that you will auto-login (section 4), e.g. `ci`. All in that user's Terminal.

1. GitHub → the repo → **Settings → Actions → Runners → New runner → New self-hosted runner**, choose **macOS** and **ARM64**
   (or X64 for an Intel Mac). The page shows the download commands with the current version and a **token**. The token expires
   after about an hour and is for you only: **never paste it into the repo, a chat or a report.**
2. Run the download commands from that page (they create `~/actions-runner`), then configure with your token:
   ```sh
   cd ~/actions-runner
   ./config.sh --url https://github.com/<owner>/<repo> --token <TOKEN-FROM-THE-PAGE> \
     --name notivelo-mac --labels notivelo-mac --work _work --unattended
   ```
   The runner gets the labels `self-hosted`, `macOS`, `ARM64` and `notivelo-mac` (the workflows ask for
   `[self-hosted, macOS, notivelo-mac]`).
3. Do **not** run `sudo ./svc.sh install`: that is a LaunchDaemon (see next section). Just test it once in the foreground:
   `./run.sh`, check the runner shows **Idle** in GitHub, then Ctrl+C.

## 4. Run it as a LaunchAgent in the GUI session (not a LaunchDaemon)

XCUITest must drive the screen, so the runner must live in the logged-in user's **GUI session**. A LaunchDaemon (what
`svc.sh install` makes) runs outside it and the UI tests fail with "not authorized for UI automation" or "Failed to initialize
for UI testing". The runner's own `./svc.sh install` run as a normal user (no `sudo`) installs a **LaunchAgent**; use it:

```sh
cd ~/actions-runner
./svc.sh install        # as the logged-in user, no sudo: creates ~/Library/LaunchAgents/actions.runner.*.plist
./svc.sh start
./svc.sh status         # "Started"
```

Make sure it is an agent: `ls ~/Library/LaunchAgents | grep actions.runner` lists a plist and
`ls /Library/LaunchDaemons | grep actions.runner` lists nothing. Log files: `~/Library/Logs/actions.runner.*`.

**Auto-login**, so the session exists after a reboot or power cut:

1. System Settings → **Users & Groups** → Automatically log in as → pick the CI user (needs FileVault **off**, else the option is
   greyed out: Privacy & Security → FileVault → Turn Off). Use a password you do not use elsewhere.
2. System Settings → **Lock Screen** → "Require password after screen saver or display begins": **Never**.
3. Reboot once and confirm: the desktop shows without typing a password, and the runner is **Idle** in GitHub.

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
logged in as the CI user. After that CI runs without a prompt.

1. **Developer mode for UI automation:** `sudo DevToolsSecurity -enable` and `sudo dseditgroup -o edit -a "$(whoami)" -t user _developer`.
2. **Accessibility** (System Settings → Privacy & Security → Accessibility): add and enable
   - **Xcode**,
   - **Terminal** (or the app that started the runner),
   - the UI test runner **NotiveloMacBddTests-Runner** (it appears here after step 4 below; enable it),
   - the runner itself: `~/actions-runner/bin/Runner.Listener` (use "+" then ⌘⇧G to type the path), and `/bin/bash`,
     `/usr/bin/xcodebuild` if you want to be safe.
3. **Automation** (Privacy & Security → Automation): allow the runner/Terminal to control **System Events** and **Xcode** when asked.
4. **Grant by running the suite once by hand** in Terminal (the prompts appear while a person watches):
   ```sh
   git clone https://github.com/<owner>/<repo>.git ~/nv-first-run && cd ~/nv-first-run/apps/apple   # branch rewrite/native
   xcodegen generate
   xcodebuild test -project Notivelo.xcodeproj -scheme NotiveloMacBdd -destination platform=macOS CODE_SIGNING_ALLOWED=NO
   ```
   (It may fail for lack of the generated scenarios; that is fine. You want the macOS dialogs "… would like to control this
   computer using accessibility features" and "Enable UI Automation": click **Allow** / enter the CI user's password.)
   Then run `xcrun simctl boot` of an iPad once and let Xcode's "Enable Developer Mode" / "Enable UI Automation" prompts finish.
5. **Screen Recording** (Privacy & Security → Screen & System Audio Recording): allow **Xcode** and the **test runner**
   (screenshots in failure artifacts need it).
6. Re-run the **Mac runner → smoke** workflow, then **BDD → platforms=apple, suite=smoke, runner=self**. If the Mac column says
   "setup failed: not authorized for UI automation", a permission above is missing: add it and re-run.

A Mac OS major update or an Xcode update can reset these; if the Mac column turns to "setup failed" after one, repeat step 2–4.

## 7. Disk cleanup

- **Per run:** the BDD apple job deletes its own DerivedData (`dd-bdd-ios`, `dd-bdd-mac`) and shuts the simulators down at the end.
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
   11-inch in the simulator list and "console user" equal to the runner user.
3. Actions → **BDD** → Run workflow → `platforms=apple`, `suite=smoke`, `runner=self`.
4. Push to `rewrite/native`: TestFlight (`apple-native.yml`) and **Apple BDD (test Mac)** start side by side.

## Security (public repo)

A self-hosted runner executes the workflow code of whoever can run workflows. In a **public** repository, never let a pull
request from a fork reach it: the workflows here run on this Mac only for `push` to `rewrite/native`, `workflow_dispatch` and
the schedule, none for `pull_request`. Keep Settings → Actions → General → "Fork pull request workflows" on **Require approval
for all outside collaborators**, and do not add a `pull_request` trigger to any job with `runs-on: [self-hosted, …]`. Keep
nothing secret on the Mac (no signing keys: none of these jobs need any; the BDD apps build with `CODE_SIGNING_ALLOWED=NO`).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Runner offline | The CI user is not logged in (reboot → auto-login), or `./svc.sh status`; `./svc.sh start` |
| "not authorized for UI automation", Mac column "setup failed" | Section 6 (Accessibility / Automation / DevToolsSecurity) |
| UI tests hang at start | The screen is locked or asleep: section 5; or a dialog covers the screen (take a screenshot with Screen Sharing) |
| "no iPad simulator" | Section 2: install the iOS runtime, create the iPad |
| Disk full | Section 7 `cleanup` |
| Mac off for a while | Run BDD with `runner=hosted` |
