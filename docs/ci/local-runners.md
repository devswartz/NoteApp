# Local runners: workpc and homepc

Two of Devon's PCs build and test the Windows app, so CI and workers don't wait for hosted
`windows-latest` runners and FlaUI tests run on a real desktop:

| PC | Role | Tailscale IP | SSH server | Actions runner |
|---|---|---|---|---|
| **workpc** (Work PC, Windows name `<workpc-hostname>`, signs in as domain user `<domain-user>`, not a local admin) | Workers run here. Always on, always signed in, never sleeps. | `<workpc-tailscale-ip>` | **no** (no admin rights; not needed) | `workpc`, id 21 |
| **homepc** | Builds when Devon is away from home. Sleeps on its own; the CI router wakes it. | `<homepc-tailscale-ip>` | yes, key-only | `homepc` (after `scripts/ci/homepc-setup.ps1`) |

Both are **x64 only**. arm64 builds (they need the MSVC ARM64 tools, which workpc doesn't have) stay
on hosted CI (`windows.yml`) or homepc.

## CI router

Runs on the homelab (`<router-host>`, port 8991; reachable from workpc through Tailscale subnet routes,
`tailscale set --accept-routes`, already on):

- `GET http://<router-host>:8991/ci/target` returns
  `{"target":"homepc"|"workpc","reason":"...","location":"...","awake":{"homepc":bool,"workpc":bool},"updated":"..."}`.
  The target is the PC Devon is **not** using (Devon not home: homepc; Devon home: workpc).
- `POST /ci/wake?target=homepc` wakes it and waits up to 120 s; 429 if called again within 60 s;
  `&dry=1` tests it.
- `GET /healthz` returns `{"ok": true}`.
- The router also moves the `notivelo-win` runner label to the chosen runner **by name**, so the
  runner names must stay exactly `workpc` and `homepc`, and nobody else adds that label.

## The Actions runners

Not a Windows service: a service runs in session 0 without a desktop, and FlaUI needs one. Instead:

- `C:\actions-runner` (actions-runner-win-x64, SHA256 checked against the release notes), registered
  with `--name <pc> --labels self-hosted,Windows,X64 --work _work --replace`.
- Task Scheduler task **`notivelo-runner`** (same on homepc and workpc since 2026-12-11), "Run only when
  user is logged on", not elevated (current user, interactive so FlaUI sees the desktop):
  - Action: `C:\WINDOWS\System32\conhost.exe`, arguments `--headless cmd /c "C:\actions-runner\run.cmd"`,
    start in `C:\actions-runner`. **Headless: there is no console window** (a visible `run.cmd` window got
    closed on 2026-12-11 and that stopped the runner). The action lives as long as the runner.
  - Triggers: at log on, plus a time trigger repeating every 5 minutes (PT5M) for 3650 days, so a runner that
    exited is started again within 5 minutes.
  - Settings: MultipleInstances IgnoreNew (never a second copy), restart on failure every minute (PT1M) up to
    999 times, no time limit, priority 7 (BelowNormal, so the PC stays responsive while a job runs), hidden.
  - `run.cmd` itself restarts the listener after updates. To start it by hand: `schtasks /run /tn notivelo-runner`.
  - **Restarting the runner**: `Stop-ScheduledTask` alone leaves `Runner.Listener` running. First check that no
    job is running (`busy: false` in the status call below), then `Stop-ScheduledTask -TaskName notivelo-runner`,
    then stop only the `Runner.Listener.exe` / `Runner.Worker.exe` processes whose path is under
    `C:\actions-runner` (by PID, after checking `Get-CimInstance Win32_Process ... ExecutablePath`), then
    `Start-ScheduledTask -TaskName notivelo-runner` and check the runner is online again.
  - Created by `scripts/ci/homepc-setup.ps1` (re-run safe; it re-registers the task with `-Force`).
- Status: `gh api repos/devswartz/NoteApp/actions/runners --jq '.runners[]|{id,name,status,busy}'`.
- Workflows using them (merged into rewrite/native as 42aafb6e, 2026-12-11): `windows.yml` (x64 build, unit tests, portable,
  MSIX) and `windows-core.yml` (x64 core build + C# smoke test) use
  `runs-on: [self-hosted, Windows, notivelo-win]`, but only for `push`, `workflow_dispatch` and pull requests whose
  head repo is this repo (`github.event.pull_request.head.repo.full_name == github.repository`); fork PRs get
  `windows-latest`, and there is no `pull_request_target`. The FlaUI UI tests (`windows-uitest`) are on `windows-latest` for
  now (see below); their self-hosted steps are kept so they can move back. arm64 (workpc has no MSVC ARM64 tools), the installers,
  signing, the installer smoke test (it would install into Devon's profile) and the core NuGet layout stay GitHub-hosted.
  - `scripts/ci/self-hosted-bootstrap.ps1` (first step, `shell: cmd`): puts Git Bash on PATH (workpc's Git is a per-user
    install with only `git\cmd` on PATH) and sets `core.autocrlf=false` in the runner's checkout only (CRLF breaks the .sh scripts).
  - `scripts/ci/self-hosted-env.sh setup|save` replaces setup-dotnet / setup-node / rust-toolchain / rust-cache: version
    checks only; the pinned Rust toolchain is used (or installed per user) without changing rustup's default; caches
    (CARGO_HOME, NuGet, uniffi-bindgen-cs, the cargo target dir) under `C:\actions-runner\_work\_nv-cache`; TEMP/TMP
    point at the job's temp dir so no file from Devon's own %TEMP% is uploaded (public repo).
  - No `pwsh` on the PCs: steps that run there use `shell: powershell` or `cmd`.
  - homepc: Smart App Control / Application Control blocked a cargo build-script exe (os error 4551) on 2026-12-11; Rust
    builds there need it off (Devon's decision).
  - UI tests on workpc (2026-12-11, twice): 11 of 203 failed and the suite overran the 25-min step. Failing:
    InputTests.{System_clipboard_round_trip, Select_all_and_ctrl_arrows, Copy_and_paste_within_and_across_boxes,
    Shift_arrows_select_and_typing_replaces}, Left4Tests.{Ctrl_Shift_M_opens_the_block_menu_from_the_keyboard,
    Shift_picks_a_range_and_the_bar_sets_a_priority_and_deletes}, Left6Tests (two Ctrl+Alt+N Quick Capture tests),
    InkTests.{Rotate_handle_turns_the_selection, Resize_handle_scales_the_selection}, Left3Tests.A_team_takes_a_member_from_its_Members_menu
    (first run also Left13Tests.Arrow_keys_nudge_the_selected_box). Pattern: Shift never applied to injected input (caret moves,
    nothing selected). Session not locked, layout en-US, Sticky Keys off, no clipboard manager. Running on workpc: Parsec
    (parsecd, remote session/virtual input), TeamViewer, Logi Options+ (keyboard hooks) and Devon's own Notivelo (holds Ctrl+Alt+N).
    Best guess: Parsec/TeamViewer resyncing modifier state, or a Logi Options+ hook; plus Devon's Notivelo for Quick Capture.

workpc toolchain (checked 2026-12-11): git 2.54 (core.longpaths true, LongPathsEnabled=1), rustup with
Rust 1.99.1 and the x64/arm64 Windows targets, uniffi-bindgen-cs, .NET SDK 8.0.428 (+10.0),
Visual Studio Community 2026 (18.10) with C++ x64 tools, Windows 10/11 SDKs (22621, 26100; makeappx and
signtool), node 24. No MSVC ARM64 tools (needs admin; arm64 stays off this PC). Power settings are
untouched (the PC never sleeps).

### homepc setup

On homepc, signed in as Devon, in an elevated PowerShell:

```powershell
git clone https://github.com/devswartz/NoteApp.git C:\nv-build\NoteApp   # or any checkout with this file
powershell -NoProfile -ExecutionPolicy Bypass -File C:\nv-build\NoteApp\scripts\ci\homepc-setup.ps1
```

It installs and starts sshd (key-only, firewall TCP 22 from `<lan-subnet>` and 100.64.0.0/10 only),
puts workpc's build key into `C:\ProgramData\ssh\administrators_authorized_keys` (ACL SYSTEM +
Administrators), sets "require sign-in on wake" to Never, enables long paths, registers the runner
`homepc` with the same task, and lists any missing toolchain pieces. It needs `gh` signed in for the
registration token (or `-RegistrationToken`). It prints the SSH login name; if it isn't the same as
the user name on workpc, set `NV_BUILD_SSH_USER` on workpc.

The toolchain check at the end of the script only warns (a missing tool is printed as
`MISSING: <tool> - install with: <command>`); the whole script is safe to re-run after a partial run.

#### homepc toolchain: `scripts/ci/homepc-tools.ps1`

One elevated run installs only what is missing and prints what it did (`-Check` = dry run, `-Only vs,rust,...`
limits it). Sources: `windows.yml`, `windows-core.yml`, `crates/nv-core/build-windows.sh` (there is no
`global.json`; the apps target `net8.0-windows10.0.19041.0`). Equivalent manual commands:

```powershell
winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements
winget install -e --id Microsoft.VisualStudio.2022.BuildTools --accept-package-agreements --accept-source-agreements --override "--passive --norestart --wait --add Microsoft.VisualStudio.Workload.VCTools --add Microsoft.VisualStudio.Component.VC.Tools.x86.x64 --add Microsoft.VisualStudio.Component.VC.Tools.ARM64 --add Microsoft.VisualStudio.Component.Windows11SDK.22621 --add Microsoft.VisualStudio.Component.Windows11SDK.26100 --add Microsoft.VisualStudio.Workload.ManagedDesktopBuildTools --includeRecommended"
winget install -e --id Rustlang.Rustup --accept-package-agreements --accept-source-agreements
rustup toolchain install 1.99.1 --profile minimal ; rustup default 1.99.1
rustup target add x86_64-pc-windows-msvc aarch64-pc-windows-msvc
cargo install uniffi-bindgen-cs --locked --git https://github.com/NordSecurity/uniffi-bindgen-cs --tag "v0.12.0+v0.32.0"
winget install -e --id Microsoft.DotNet.SDK.8 --accept-package-agreements --accept-source-agreements
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
winget install -e --id GitHub.cli --accept-package-agreements --accept-source-agreements   # runner registration token
```

Install Visual Studio before Rust (rustc links with the MSVC linker). Open a new shell afterwards so PATH
updates apply; a reboot may be needed after Visual Studio.

## scripts/remote-build.ps1

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/remote-build.ps1 <build|unit|ui> [branch] [-Filter <dotnet test filter>] [-Target homepc|workpc|local]
```

| Mode | What runs (Release, x64) |
|---|---|
| `build` | `nv_core.dll` + C# bindings (`crates/nv-core/build-windows.sh`, x64 only) when `crates/`, `Cargo.toml` or `Cargo.lock` changed; restore + third-party notices; `dotnet build` of `Notivelo.Windows.csproj -p:Platform=x64` |
| `unit` | the core as above; `dotnet test` of `Notivelo.Windows.Tests` and of the core's `Notivelo.Core.Tests` (corpus) |
| `ui` | the core; app built unpackaged into `out-ui`; FlaUI tests `Notivelo.Windows.UiTests` (without LookShots unless `-Filter` says otherwise), screenshots of failures in `uitest-shots` |

Flow:

1. Asks the router (`NV_CI_TARGET_URL`, default `http://<router-host>:8991/ci/target`) for the target.
   Router down: builds here.
2. Target is this PC: runs here. Without `[branch]` that is your own checkout as it is (uncommitted
   changes included); with `[branch]` it builds `origin/<branch>` in `C:\nv-build\NoteApp`.
3. Otherwise (in practice: on workpc, target homepc): if homepc is asleep it calls `POST /ci/wake` and
   waits for port 22. If the target has no SSH (e.g. workpc, or homepc before its setup), it builds here.
4. Without `[branch]` it pushes your committed `HEAD` to a throwaway ref
   `refs/nvbuild/<user>-<short-sha>` (warns about uncommitted changes, which are not included).
   It is deliberately **not** under `refs/heads/`: a new branch would start `rust.yml`,
   `windows-core.yml` and `android-core.yml` on GitHub. With `[branch]` nothing is pushed.
5. Copies itself to `C:\nv-build\remote-build.ps1` on the target (scp), then runs it over SSH
   (`ssh -i ~/.ssh/id_ed25519_nvbuild <NV_BUILD_SSH_USER>@<tailscale ip>`). There it clones
   `C:\nv-build\NoteApp` if missing, fetches the ref, checks it out detached, `git clean -fd`
   (target/, bin/, obj/ stay as caches), and runs the mode, streaming the output. One build per PC at a
   time (a lock file `C:\nv-build\NoteApp.lock`; a second one waits).
6. `ui` over SSH: SSH sessions have no desktop, so the script runs the UI tests as a one-shot
   scheduled task in the user's interactive session and streams its log. Devon's account must be
   signed in there with the desktop unlocked (homepc: sign-in on wake = Never; check the screen-saver
   lock too).
7. Deletes the throwaway ref and exits with the remote exit code.

Environment variables: `NV_CI_TARGET_URL`, `NV_CI_TARGET` (skip the router), `NV_BUILD_SSH_USER`,
`NV_BUILD_HOST_HOMEPC` / `NV_BUILD_HOST_WORKPC` (IPs), `NV_CI_SELF` (which PC this is, when the
Tailscale IP doesn't tell).

## For workers

- Commit first; then from your worktree:
  `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/remote-build.ps1 unit`
  (or `build`, `ui`). The exit code is the result; the output streams to your terminal.
- To run a single UI test: `... ui -Filter "FullyQualifiedName~TaskTests"`.
- To test a pushed branch without your checkout: `... unit rewrite/native`.
- Don't run `ui` from an SSH session or a service; and don't move the mouse or type on the target PC
  while UI tests run (FlaUI uses the real mouse and keyboard). On workpc this means: Devon is away
  (the router only picks workpc when Devon is home, i.e. not at work).
- The first build on a PC compiles the Rust core (several minutes); later ones reuse it unless the core
  changed.
- Never add the `notivelo-win` label to a runner; the router owns it.
