<#
.SYNOPSIS
  Build or test the Windows app on whichever of Devon's PCs the CI router picks (homepc or workpc).

.DESCRIPTION
  scripts/remote-build.ps1 <build|unit|ui> [branch]

  1. Asks the CI router (NV_CI_TARGET_URL, default http://<router-host>:8991/ci/target) which PC to use.
  2. If that PC is this one (or cannot be reached by SSH, e.g. workpc has no sshd), runs here.
  3. Otherwise wakes it if needed (POST /ci/wake, homepc only), pushes HEAD to a throwaway ref
     (refs/nvbuild/<user>-<short-sha>: not a branch, so no workflow runs), copies this script there,
     and runs it over SSH (key ~/.ssh/id_ed25519_nvbuild), streaming the output. The throwaway ref is
     deleted afterwards. The exit code is the remote one.

  Modes (x64 only; arm64 stays on hosted CI):
    build  nv_core.dll (x64) if the core changed + dotnet build of the app, Release x64
    unit   the unit test projects: Notivelo.Windows.Tests and the core's Notivelo.Core.Tests (no UI)
    ui     the FlaUI UI tests (unpackaged app, offline mode), in the interactive desktop session

  Without [branch] it builds your committed HEAD (uncommitted changes are NOT included; it warns).
  With [branch] it builds origin/<branch> as it is on GitHub.

  Docs: docs/ci/local-runners.md.

.EXAMPLE
  pwsh scripts/remote-build.ps1 unit
  pwsh scripts/remote-build.ps1 ui rewrite/native -Filter "FullyQualifiedName~Tasks"
  pwsh scripts/remote-build.ps1 build -Target local
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0, Mandatory = $true)][ValidateSet('build', 'unit', 'ui')][string]$Mode,
  [Parameter(Position = 1)][string]$Branch,
  # Router URL; env NV_CI_TARGET_URL overrides the default.
  [string]$TargetUrl = $(if ($env:NV_CI_TARGET_URL) { $env:NV_CI_TARGET_URL } else { 'http://<router-host>:8991/ci/target' }),
  # Skip the router: homepc, workpc or local.
  [ValidateSet('', 'homepc', 'workpc', 'local')][string]$Target = $(if ($env:NV_CI_TARGET) { $env:NV_CI_TARGET } else { '' }),
  # dotnet test --filter for unit/ui.
  [string]$Filter,
  # SSH login on the target (env NV_BUILD_SSH_USER; default: your user name).
  [string]$SshUser = $(if ($env:NV_BUILD_SSH_USER) { $env:NV_BUILD_SSH_USER } else { $env:USERNAME }),
  [string]$SshKey = $(Join-Path $HOME '.ssh\id_ed25519_nvbuild'),
  # Where builds that are not in your own checkout happen (remote, or local with [branch]).
  [string]$BuildRoot = 'C:\nv-build\NoteApp',
  # ---- internal: used by the script itself on the build PC ----
  [string]$Checkout,          # ref on origin to fetch into $BuildRoot and run there
  [switch]$Run,               # run $Mode in the repo this script is in (or -RepoRoot)
  [string]$RepoRoot,
  [string]$ExitFile           # set when running inside the interactive-session task
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$Hosts = @{
  homepc = $(if ($env:NV_BUILD_HOST_HOMEPC) { $env:NV_BUILD_HOST_HOMEPC } else { '<homepc-tailscale-ip>' })
  workpc = $(if ($env:NV_BUILD_HOST_WORKPC) { $env:NV_BUILD_HOST_WORKPC } else { '<workpc-tailscale-ip>' })
}
$RepoUrl = 'https://github.com/devswartz/NoteApp.git'
$UniffiTag = 'v0.12.0+v0.32.0'   # keep in step with .github/workflows/windows*.yml

function Say([string]$m) { Write-Host "[remote-build] $m" }

# ------------------------------------------------------------------------------------------------
# Running the build itself (this PC, a given checkout)
# ------------------------------------------------------------------------------------------------

function Invoke-Native([string]$exe, [string[]]$argv) {
  Say "> $exe $($argv -join ' ')"
  & $exe @argv | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "$exe exited with $LASTEXITCODE" }
}

function Get-GitBash {
  $git = (Get-Command git -ErrorAction Stop).Source           # ...\Git\cmd\git.exe
  $bash = Join-Path (Split-Path (Split-Path $git)) 'bin\bash.exe'
  if (-not (Test-Path $bash)) { throw "Git Bash not found next to $git (WSL's bash is not used)" }
  $bash
}

function Update-Core([string]$root) {
  # Rebuild nv_core.dll (x64) + the C# bindings only when crates/, Cargo.* or the generator changed.
  $out = Join-Path $root 'target\windows\NotiveloCore'
  $stampFile = Join-Path $root 'target\windows\.nvbuild-core-stamp'
  Push-Location $root
  try {
    $tree = (& git rev-parse HEAD:crates HEAD:Cargo.toml HEAD:Cargo.lock) -join ','
    $dirty = (& git status --porcelain -- crates Cargo.toml Cargo.lock) -join ''
  } finally { Pop-Location }
  $stamp = "$tree|$UniffiTag|x64"
  $have = if (Test-Path $stampFile) { (Get-Content $stampFile -Raw).Trim() } else { '' }
  if (-not $dirty -and $have -eq $stamp -and (Test-Path "$out\generated\nv_core.cs") -and (Test-Path "$out\runtimes\win-x64\native\nv_core.dll")) {
    Say 'core unchanged: reusing target/windows/NotiveloCore'
    return
  }
  if (-not (Get-Command uniffi-bindgen-cs -ErrorAction SilentlyContinue)) {
    Invoke-Native cargo @('install', 'uniffi-bindgen-cs', '--locked', '--git', 'https://github.com/NordSecurity/uniffi-bindgen-cs', '--tag', $UniffiTag)
  }
  $env:NV_TARGETS = 'x86_64-pc-windows-msvc'
  Invoke-Native (Get-GitBash) @((Join-Path $root 'crates/nv-core/build-windows.sh'))
  if (-not $dirty) { Set-Content -Path $stampFile -Value $stamp -Encoding ascii }
}

function Update-Notices([string]$root) {
  # Settings > About reads Assets/third-party-notices.json (gitignored); CI makes it the same way.
  Invoke-Native dotnet @('restore', (Join-Path $root 'apps\windows\Notivelo.Windows.sln'))
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Say 'node not found: skipping third-party notices'; return }
  Push-Location $root
  try {
    & node scripts/notices.mjs --rust --nuget apps/windows/Notivelo.Windows/obj/project.assets.json --out apps/windows/Notivelo.Windows/Assets/third-party-notices.json | Out-Host
    if ($LASTEXITCODE -ne 0) { Say "WARNING: scripts/notices.mjs exited with $LASTEXITCODE (licence check?) - continuing" }
  } finally { Pop-Location }
}

function Invoke-Mode([string]$root, [string]$mode) {
  $root = (Resolve-Path $root).Path
  $app = Join-Path $root 'apps\windows'
  Say "mode $mode in $root on $([Environment]::MachineName) ($((& git -C $root rev-parse --short HEAD)))"
  $env:CARGO_TERM_COLOR = 'never'
  $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
  $env:DOTNET_NOLOGO = '1'
  Update-Core $root
  $f = @(); if ($Filter) { $f = @('--filter', $Filter) }
  switch ($mode) {
    'build' {
      Update-Notices $root
      Invoke-Native dotnet @('build', "$app\Notivelo.Windows\Notivelo.Windows.csproj", '-c', 'Release', '-p:Platform=x64')
    }
    'unit' {
      $failed = @()
      & dotnet test "$app\Notivelo.Windows.Tests\Notivelo.Windows.Tests.csproj" -c Release @f | Out-Host
      if ($LASTEXITCODE -ne 0) { $failed += 'Notivelo.Windows.Tests' }
      $env:NV_CORPUS_DIR = Join-Path $root 'tests\corpus'
      & dotnet test "$root\target\windows\NotiveloCore\Tests\Notivelo.Core.Tests" -c Release @f | Out-Host
      if ($LASTEXITCODE -ne 0) { $failed += 'Notivelo.Core.Tests' }
      if ($failed) { throw "failed: $($failed -join ', ')" }
    }
    'ui' {
      Update-Notices $root
      $outUi = Join-Path $root 'out-ui'
      Invoke-Native dotnet @('build', "$app\Notivelo.Windows\Notivelo.Windows.csproj", '-c', 'Release', '-p:Platform=x64', '-p:WindowsPackageType=None', '-o', $outUi)
      $env:NOTIVELO_EXE = Join-Path $outUi 'Notivelo.exe'
      $env:UITEST_SHOTS = Join-Path $root 'uitest-shots'
      $env:LOOK_SHOTS = Join-Path $root 'look-shots'
      $uf = if ($Filter) { $Filter } else { 'FullyQualifiedName!~LookShots' }
      Invoke-Native dotnet @('test', "$app\Notivelo.Windows.UiTests\Notivelo.Windows.UiTests.csproj", '-c', 'Release', '--filter', $uf, '--logger', 'console;verbosity=normal')
      Say "failure screenshots (if any): $env:UITEST_SHOTS"
    }
  }
}

function Lock-BuildRoot([string]$root) {
  # One build per checkout at a time (two workers aiming at the same PC queue here).
  $lockPath = "$root.lock"
  New-Item -ItemType Directory -Force (Split-Path $lockPath) | Out-Null
  $waited = $false
  while ($true) {
    try { return [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch { if (-not $waited) { Say "waiting for another build in $root ..."; $waited = $true }; Start-Sleep -Seconds 5 }
  }
}

function Sync-Checkout([string]$root, [string]$ref) {
  if (-not (Test-Path (Join-Path $root '.git'))) {
    New-Item -ItemType Directory -Force (Split-Path $root) | Out-Null
    Invoke-Native git @('clone', '-c', 'core.longpaths=true', $RepoUrl, $root)
  }
  Invoke-Native git @('-C', $root, 'fetch', '--force', '--no-tags', 'origin', "+$($ref):refs/remotes/nvbuild/current")
  Invoke-Native git @('-C', $root, 'checkout', '--force', '--detach', 'refs/remotes/nvbuild/current')
  # Untracked (not ignored) leftovers go; target/, bin/, obj/ stay as build caches.
  Invoke-Native git @('-C', $root, 'clean', '-fdq')
}

function Test-InteractiveDesktop {
  # sshd sessions have no desktop; FlaUI needs one.
  return -not ($env:SSH_CONNECTION -or $env:SSH_CLIENT)
}

function Invoke-InDesktopSession([string]$root) {
  # Runs "-Run -Mode ui" as a one-shot scheduled task in this user's interactive session
  # (the user must be signed in there with the desktop unlocked) and streams its log back.
  $id = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $dir = Join-Path (Split-Path $root) 'logs'; New-Item -ItemType Directory -Force $dir | Out-Null
  $log = Join-Path $dir "ui-$id.log"; $exit = Join-Path $dir "ui-$id.exit"
  $name = "nvbuild-ui-$id"
  $ps = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Mode ui -Run -RepoRoot `"$root`" -ExitFile `"$exit`""
  if ($Filter) { $ps += " -Filter `"$Filter`"" }
  $user = "$env:USERDOMAIN\$env:USERNAME"
  $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $ps > `"$log`" 2>&1" -WorkingDirectory $root
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 60) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  $st = @{ pos = 0L }
  $pump = {
    if (Test-Path $log) {
      $fs = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
      try { $fs.Seek($st.pos, 'Begin') | Out-Null; $sr = New-Object IO.StreamReader($fs); $chunk = $sr.ReadToEnd(); $st.pos = $fs.Position } finally { $fs.Dispose() }
      if ($chunk) { [Console]::Out.Write($chunk) }
    }
  }
  try {
    Start-ScheduledTask -TaskName $name
    Say "UI tests started in $user's desktop session (task $name)"
    $started = Get-Date
    while ($true) {
      . $pump
      if (Test-Path $exit) { Start-Sleep -Seconds 1; . $pump; break }
      $state = (Get-ScheduledTask -TaskName $name).State
      if ($state -eq 'Ready' -and ((Get-Date) - $started).TotalSeconds -gt 20) {
        Start-Sleep -Seconds 2; . $pump
        if (-not (Test-Path $exit)) { Say "the task ended without an exit code: is $user signed in on this PC's desktop?"; return 1 }
      }
      if (((Get-Date) - $started).TotalMinutes -gt 60) { Say 'UI tests timed out (60 min)'; Stop-ScheduledTask -TaskName $name; return 1 }
      Start-Sleep -Seconds 1
    }
    return [int](Get-Content $exit -Raw).Trim()
  } finally {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  }
}

# ---- internal entry points ----

if ($Run) {
  $root = if ($RepoRoot) { $RepoRoot } else { Split-Path $PSScriptRoot }
  $code = 0
  try { Invoke-Mode $root $Mode } catch { Write-Host "[remote-build] FAILED: $_"; $code = 1 }
  if ($ExitFile) { Set-Content -Path $ExitFile -Value $code -Encoding ascii }
  exit $code
}

if ($Checkout) {
  $lock = Lock-BuildRoot $BuildRoot
  try {
    Sync-Checkout $BuildRoot $Checkout
    if ($Mode -eq 'ui' -and -not (Test-InteractiveDesktop)) { $code = Invoke-InDesktopSession $BuildRoot }
    else {
      $code = 0
      try { Invoke-Mode $BuildRoot $Mode } catch { Write-Host "[remote-build] FAILED: $_"; $code = 1 }
    }
  } finally { $lock.Dispose() }
  exit $code
}

# ------------------------------------------------------------------------------------------------
# Client side: pick a PC, push, run there
# ------------------------------------------------------------------------------------------------

function Get-SelfName {
  if ($env:NV_CI_SELF) { return $env:NV_CI_SELF }
  $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object { $_.IPAddress })
  foreach ($k in $Hosts.Keys) { if ($ips -contains $Hosts[$k]) { return $k } }
  return ''
}

function Get-RouterBase([string]$url) { $url -replace '/ci/target/?$', '' }

function Resolve-Target {
  if ($Target) { return @{ target = $Target; awake = $true; reason = 'given' } }
  try {
    $r = Invoke-RestMethod -Uri $TargetUrl -TimeoutSec 8
    $awake = $true
    if ($r.awake -is [bool]) { $awake = $r.awake }
    elseif ($r.awake -and ($r.awake.PSObject.Properties.Name -contains $r.target)) { $awake = [bool]$r.awake.($r.target) }
    return @{ target = [string]$r.target; awake = $awake; reason = "$($r.reason)" }
  } catch {
    Say "router not reachable ($TargetUrl): $($_.Exception.Message) - building here"
    return @{ target = 'local'; awake = $true; reason = 'router unreachable' }
  }
}

function Wait-Awake([string]$name) {
  $base = Get-RouterBase $TargetUrl
  Say "$name is asleep: asking the router to wake it (up to 120 s)"
  for ($i = 0; $i -lt 3; $i++) {
    try { Invoke-RestMethod -Method Post -Uri "$base/ci/wake?target=$name" -TimeoutSec 150 | Out-Null; break }
    catch {
      $status = $null; try { $status = [int]$_.Exception.Response.StatusCode } catch {}
      if ($status -eq 429) { Say 'wake already requested recently: waiting 60 s'; Start-Sleep -Seconds 60 } else { Say "wake failed: $($_.Exception.Message)"; break }
    }
  }
  # SSH up?
  $deadline = (Get-Date).AddMinutes(4)
  while ((Get-Date) -lt $deadline) {
    $c = New-Object Net.Sockets.TcpClient
    try { $iar = $c.BeginConnect($Hosts[$name], 22, $null, $null); if ($iar.AsyncWaitHandle.WaitOne(3000) -and $c.Connected) { return $true } } catch {} finally { $c.Close() }
    Start-Sleep -Seconds 5
  }
  return $false
}

function Test-Ssh([string]$name) {
  $c = New-Object Net.Sockets.TcpClient
  try { $iar = $c.BeginConnect($Hosts[$name], 22, $null, $null); return ($iar.AsyncWaitHandle.WaitOne(3000) -and $c.Connected) } catch { return $false } finally { $c.Close() }
}

function Invoke-Here {
  if ($Branch) {
    & $PSCommandPath -Mode $Mode -Checkout "refs/heads/$Branch" -BuildRoot $BuildRoot -Filter $Filter | Out-Host
    return $LASTEXITCODE
  }
  # Your own checkout, as it is (uncommitted changes included).
  $root = Split-Path $PSScriptRoot
  if ($Mode -eq 'ui' -and -not (Test-InteractiveDesktop)) { Say 'ui needs a desktop session; run it from a desktop session (not over SSH)'; return 1 }
  try { Invoke-Mode $root $Mode; return 0 } catch { Write-Host "[remote-build] FAILED: $_"; return 1 }
}

$self = Get-SelfName
$t = Resolve-Target
Say "router: target=$($t.target) awake=$($t.awake) ($($t.reason)); this PC: $(if ($self) { $self } else { 'unknown' })"
$dest = $t.target
if ($dest -eq $self) { $dest = 'local' }
if ($dest -ne 'local' -and -not $Hosts.ContainsKey($dest)) { Say "unknown target '$dest' - building here"; $dest = 'local' }
if ($dest -ne 'local' -and -not (Test-Path $SshKey)) { Say "no SSH key at $SshKey - building here"; $dest = 'local' }

if ($dest -ne 'local') {
  if (-not $t.awake -and $dest -eq 'homepc') { if (-not (Wait-Awake $dest)) { Say "$dest did not come up - building here"; $dest = 'local' } }
  elseif (-not (Test-Ssh $dest)) { Say "$dest has no SSH on port 22 - building here"; $dest = 'local' }
}

if ($dest -eq 'local') { exit (Invoke-Here) }

# ---- remote ----
$hostIp = $Hosts[$dest]
$sshOpts = @('-i', $SshKey, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=30', '-l', $SshUser)
$pushed = $null
if ($Branch) {
  $ref = "refs/heads/$Branch"
} else {
  if (& git status --porcelain --untracked-files=no) { Say 'WARNING: uncommitted changes are not included in a remote build (commit them first)' }
  $sha = (& git rev-parse --short=10 HEAD).Trim()
  $who = ($env:USERNAME -replace '[^A-Za-z0-9_.-]', '').ToLower()
  $ref = "refs/nvbuild/$who-$sha"
  Say "pushing HEAD to $ref"
  & git push --quiet --force origin "HEAD:$ref"
  if ($LASTEXITCODE -ne 0) { throw 'git push of the throwaway ref failed' }
  $pushed = $ref
}
$code = 1
try {
  $remoteDir = Split-Path $BuildRoot
  & ssh @sshOpts $hostIp "powershell -NoProfile -Command New-Item -ItemType Directory -Force '$remoteDir' | Out-Null"
  if ($LASTEXITCODE -ne 0) { throw "ssh to $dest ($hostIp) failed" }
  $remoteScript = Join-Path $remoteDir 'remote-build.ps1'
  & scp -q @('-i', $SshKey, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new') $PSCommandPath "$($SshUser)@$($hostIp):$($remoteScript -replace '\\', '/')"
  if ($LASTEXITCODE -ne 0) { throw "scp to $dest failed" }
  $cmd = "powershell -NoProfile -ExecutionPolicy Bypass -File `"$remoteScript`" -Mode $Mode -Checkout $ref -BuildRoot `"$BuildRoot`""
  if ($Filter) { $cmd += " -Filter `"$Filter`"" }
  Say "running on $dest ($hostIp): $Mode"
  & ssh -T @sshOpts $hostIp $cmd
  $code = $LASTEXITCODE
} finally {
  if ($pushed) { & git push --quiet origin ":$pushed" 2>$null; Say "deleted $pushed" }
}
Say "exit code $code"
exit $code
