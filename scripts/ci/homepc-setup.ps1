<#
.SYNOPSIS
  One-time setup of homepc as a Notivelo build/test machine: SSH server for remote builds from workpc,
  "require sign-in on wake = Never", and a GitHub Actions self-hosted runner named "homepc".

.DESCRIPTION
  Run ON homepc, signed in as the account that will build (Devon), in an ELEVATED Windows PowerShell
  ("Run as administrator"; it is the same account, just elevated):

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ci\homepc-setup.ps1

  What it does (each step is idempotent, so it can be re-run):
    1. OpenSSH server: installs the Windows capability, sshd automatic + started.
    2. Firewall: the stock "OpenSSH-Server-In-TCP" rule (any address) is disabled; a rule "nvbuild-sshd"
       allows TCP 22 only from <lan-subnet> (home LAN) and 100.64.0.0/10 (Tailscale).
    3. sshd_config: PasswordAuthentication no, PubkeyAuthentication yes (key-only).
    4. Authorised key: workpc's build key (id_ed25519_nvbuild) goes into
       C:\ProgramData\ssh\administrators_authorized_keys (account is an admin), ACL SYSTEM + Administrators
       only; for a non-admin account into %USERPROFILE%\.ssh\authorized_keys instead.
    5. Power: "require sign-in on wake" = Never (CONSOLELOCK 0, AC and DC) on the active power plan.
       Sleep is NOT changed: homepc sleeps on its own; the CI router wakes it.
    6. Long paths: LongPathsEnabled=1 and git core.longpaths=true.
    7. GitHub Actions runner "homepc" (labels self-hosted,Windows,X64; never notivelo-win: the router on
       <router-container> moves that label) in C:\actions-runner, started by the Task Scheduler task "notivelo-runner"
       at log on and every 5 min (interactive, not elevated, below-normal priority, hidden, headless:
       conhost.exe --headless cmd /c run.cmd, so there is no window to close) so FlaUI tests see the desktop.
       Needs `gh` signed in (gh auth status) or -RegistrationToken. The token is never printed.
    8. Prints a toolchain check (warnings only, never fails). Nothing is installed here; install what is
       missing with scripts\ci\homepc-tools.ps1.

  -SkipRunner / -SkipSsh skip those parts. Docs: docs/ci/local-runners.md.
#>
[CmdletBinding()]
param(
  [string[]]$PublicKey = @('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIALjKCooINks2UJ6gDtqY+LdDyEnqb8SRBNCYw6ARVQ/ nvbuild@workpc'),
  [string]$RunnerName = 'homepc',
  [string]$RunnerDir = 'C:\actions-runner',
  [string]$RegistrationToken,
  [switch]$SkipSsh,
  [switch]$SkipRunner
)
$ErrorActionPreference = 'Stop'
function Step([string]$m) { Write-Host "`n== $m" -ForegroundColor Cyan }
function Ok([string]$m) { Write-Host "   ok: $m" }
function Warn([string]$m) { Write-Host "   WARNING: $m" -ForegroundColor Yellow }

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$isElevated = ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isElevated) { throw 'Run this in an elevated PowerShell (Run as administrator), signed in as the build account.' }
$user = $me.Name   # DOMAIN\user of the signed-in account (elevation keeps the same account)

# Is the account in the local Administrators group (directly or through a group)? Then sshd uses
# administrators_authorized_keys, not the user's own authorized_keys.
$adminSid = New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')
$userIsAdmin = @($me.Groups | Where-Object { $_.Value -eq $adminSid.Value }).Count -gt 0

if (-not $SkipSsh) {
  Step 'OpenSSH server'
  $cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0'
  if ($cap.State -ne 'Installed') { Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' | Out-Null; Ok 'installed' } else { Ok 'already installed' }
  Set-Service -Name sshd -StartupType Automatic
  Start-Service sshd   # the first start writes C:\ProgramData\ssh\sshd_config and the host keys
  Ok 'sshd automatic and running'

  Step 'Firewall: TCP 22 from <lan-subnet> and 100.64.0.0/10 only'
  Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue | Disable-NetFirewallRule
  Get-NetFirewallRule -Name 'nvbuild-sshd' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -Name 'nvbuild-sshd' -DisplayName 'OpenSSH Server (nvbuild: LAN + Tailscale only)' -Direction Inbound `
    -Protocol TCP -LocalPort 22 -RemoteAddress '<lan-subnet>', '100.64.0.0/10' -Action Allow -Profile Any | Out-Null
  Ok 'rule nvbuild-sshd; stock OpenSSH-Server-In-TCP disabled'

  Step 'sshd_config: key-only'
  $cfg = 'C:\ProgramData\ssh\sshd_config'
  $lines = Get-Content $cfg
  $lines = $lines | Where-Object { $_ -notmatch '^\s*#?\s*(PasswordAuthentication|PubkeyAuthentication)\s' -and $_ -notmatch '^# nvbuild \(' }
  # Global options must come before any Match block: put them at the top.
  $lines = @('# nvbuild (scripts/ci/homepc-setup.ps1): keys only', 'PubkeyAuthentication yes', 'PasswordAuthentication no') + $lines
  Set-Content -Path $cfg -Value $lines -Encoding ascii
  $sshdExe = Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe'
  & $sshdExe -t -f $cfg
  if ($LASTEXITCODE -ne 0) { throw "sshd -t rejected $cfg (exit $LASTEXITCODE); sshd was NOT restarted. Fix the file and re-run." }
  Restart-Service sshd
  Ok 'PasswordAuthentication no, PubkeyAuthentication yes; config validated, sshd restarted'

  Step 'Authorised key for remote builds'
  if ($userIsAdmin) {
    $keys = 'C:\ProgramData\ssh\administrators_authorized_keys'
  } else {
    $keys = Join-Path $env:USERPROFILE '.ssh\authorized_keys'
    New-Item -ItemType Directory -Force (Split-Path $keys) | Out-Null
  }
  $have = if (Test-Path $keys) { @(Get-Content $keys) } else { @() }
  foreach ($k in $PublicKey) { if ($have -notcontains $k) { $have += $k } }
  Set-Content -Path $keys -Value $have -Encoding ascii
  if ($userIsAdmin) {
    & icacls.exe $keys /inheritance:r /grant '*S-1-5-18:F' /grant '*S-1-5-32-544:F' | Out-Null      # SYSTEM, Administrators only
  } else {
    & icacls.exe $keys /inheritance:r /grant '*S-1-5-18:F' /grant '*S-1-5-32-544:F' /grant "$($user):F" | Out-Null
  }
  if ($LASTEXITCODE -ne 0) { throw "icacls failed on $keys" }
  Ok "$keys ($($PublicKey.Count) key(s))"
}

Step 'Power: require sign-in on wake = Never'
foreach ($pc in @('/SETACVALUEINDEX SCHEME_CURRENT SUB_NONE CONSOLELOCK 0', '/SETDCVALUEINDEX SCHEME_CURRENT SUB_NONE CONSOLELOCK 0', '/SETACTIVE SCHEME_CURRENT')) {
  & powercfg.exe @($pc -split ' ')
  if ($LASTEXITCODE -ne 0) { throw "powercfg $pc failed (exit $LASTEXITCODE). Fix the power plan and re-run." }
}
Ok 'CONSOLELOCK 0 (AC/DC); sleep settings unchanged'
Warn 'Also check Settings > Accounts > Sign-in options > "If you have been away" = Never, and no screen saver with "On resume, display logon screen": FlaUI tests need an unlocked desktop.'

Step 'Long paths'
New-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWord -Force | Out-Null
if (Get-Command git -ErrorAction SilentlyContinue) {
  & git config --global core.longpaths true
  if ($LASTEXITCODE -ne 0) { Warn "git config core.longpaths failed (exit $LASTEXITCODE)" }
  Ok 'LongPathsEnabled=1, git core.longpaths=true'
} else {
  Ok 'LongPathsEnabled=1'
  Warn 'git not installed yet: install it, then run: git config --global core.longpaths true'
}

if (-not $SkipRunner) {
  Step "GitHub Actions runner '$RunnerName'"
  if (-not (Test-Path "$RunnerDir\config.cmd")) {
    $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/actions/runner/releases/latest' -Headers @{ 'User-Agent' = 'nvbuild-setup' }
    $asset = $rel.assets | Where-Object { $_.name -match '^actions-runner-win-x64-.*\.zip$' } | Select-Object -First 1
    $m = [regex]::Match($rel.body, 'actions-runner-win-x64-[0-9.]+\.zip\s*<!-- BEGIN SHA win-x64 -->([0-9a-f]{64})')
    if (-not $asset -or -not $m.Success) { throw 'could not find the runner zip or its SHA256 in the release notes' }
    $dl = Join-Path $env:TEMP "nvbuild-runner-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Force $dl | Out-Null
    $zip = Join-Path $dl $asset.name
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
    $sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
    if ($sha -ne $m.Groups[1].Value) { throw "SHA256 mismatch for $($asset.name): got $sha, release notes say $($m.Groups[1].Value)" }
    Ok "$($asset.name) SHA256 verified"
    New-Item -ItemType Directory -Force $RunnerDir | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $RunnerDir)
    Remove-Item -Recurse -Force $dl
  } else { Ok "$RunnerDir already has the runner" }
  # The runner runs un-elevated as $user: give that account full control of its folder.
  & icacls.exe $RunnerDir /grant "$($user):(OI)(CI)F" /T /Q | Out-Null

  if (-not (Test-Path "$RunnerDir\.runner")) {
    $tok = $RegistrationToken
    if (-not $tok) {
      $ghOk = $false
      if (Get-Command gh -ErrorAction SilentlyContinue) {
        & gh auth status *> $null
        $ghOk = ($LASTEXITCODE -eq 0)
      }
      if ($ghOk) {
        $tok = & gh api -X POST repos/devswartz/NoteApp/actions/runners/registration-token --jq .token
        if ($LASTEXITCODE -ne 0) { $tok = $null }
      }
    }
    if (-not $tok) {
      throw ("No registration token: gh is missing, not signed in on this PC, or lacks access to devswartz/NoteApp.`n" +
        "   Either run 'gh auth login' and re-run this script, or get a token in the browser:`n" +
        "   GitHub > devswartz/NoteApp > Settings > Actions > Runners > New self-hosted runner (Windows); copy the token from the 'Configure' step (valid about 1 hour),`n" +
        "   then re-run:  .\scripts\ci\homepc-setup.ps1 -RegistrationToken <token>")
    }
    Push-Location $RunnerDir
    try {
      & .\config.cmd --unattended --url https://github.com/devswartz/NoteApp --token $tok --name $RunnerName --labels 'self-hosted,Windows,X64' --work _work --replace |
        ForEach-Object { if ($_ -notmatch [regex]::Escape($tok)) { $_ } }
      if ($LASTEXITCODE -ne 0) { throw "config.cmd exited with $LASTEXITCODE" }
    } finally { Pop-Location; Remove-Variable tok }
    & icacls.exe $RunnerDir /grant "$($user):(OI)(CI)F" /T /Q | Out-Null
    Ok "registered as $RunnerName"
  } else { Ok 'already configured (.runner exists)' }

  # The runner runs headless: conhost.exe --headless cmd /c run.cmd, so there is no console window to close
  # by accident (a visible run.cmd window got closed on 2026-12-11 and the runner stopped). The task lives
  # as long as the runner, so restart-on-failure restarts a crashed runner; the 5-minute repeat trigger also
  # starts it again if it exited cleanly (IgnoreNew: never a second copy). Priority 7 = BelowNormal; hidden.
  $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" `
    -Argument "--headless cmd /c `"$RunnerDir\run.cmd`"" -WorkingDirectory $RunnerDir
  $trigger = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $user),
    (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650))
  )
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 999 -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -Priority 7 -Hidden
  Register-ScheduledTask -TaskName 'notivelo-runner' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force `
    -Description "Notivelo GitHub Actions self-hosted runner ($RunnerName), interactive so FlaUI sees the desktop" | Out-Null
  if (-not (Get-Process Runner.Listener -ErrorAction SilentlyContinue)) { Start-ScheduledTask -TaskName 'notivelo-runner'; Ok 'task notivelo-runner registered and started' }
  else { Ok 'task notivelo-runner registered (runner already running)' }
}

Step 'Toolchain check (nothing installed; warnings only)'
# Never fails the script: every probe is wrapped, a missing tool is just listed. Install with scripts\ci\homepc-tools.ps1.
$toolsHint = 'powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ci\homepc-tools.ps1   (elevated; installs only what is missing)'
function Show-Tool([string]$Name, [string]$Install, [scriptblock]$Version) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue
  if (-not $cmd) { Write-Host "   MISSING: $Name$([char]0x2014)install with: $Install" -ForegroundColor Yellow; return }
  $v = ''
  try { $v = (& $Version 2>&1 | Select-Object -First 1 | Out-String).Trim() } catch { $v = '(version unknown)' }
  Ok "$Name $v"
}
$ErrorActionPreference = 'Continue'
try {
  Show-Tool 'git'  'winget install -e --id Git.Git' { git --version }
  Show-Tool 'rustup' 'winget install -e --id Rustlang.Rustup' { rustup --version }
  if (Get-Command rustup -ErrorAction SilentlyContinue) {
    $inst = @(& rustup target list --installed 2>$null)
    foreach ($t in 'x86_64-pc-windows-msvc', 'aarch64-pc-windows-msvc') {
      if ($inst -contains $t) { Ok "rust target $t" } else { Write-Host "   MISSING: rust target $t$([char]0x2014)install with: rustup target add $t" -ForegroundColor Yellow }
    }
  }
  Show-Tool 'cargo' 'winget install -e --id Rustlang.Rustup' { cargo --version }
  Show-Tool 'uniffi-bindgen-cs' 'cargo install uniffi-bindgen-cs --locked --git https://github.com/NordSecurity/uniffi-bindgen-cs --tag "v0.12.0+v0.32.0"' { uniffi-bindgen-cs --version }
  Show-Tool 'dotnet' 'winget install -e --id Microsoft.DotNet.SDK.8' { dotnet --list-sdks }
  if (Get-Command dotnet -ErrorAction SilentlyContinue) {
    if (-not (@(& dotnet --list-sdks 2>$null) -match '^8\.')) { Write-Host "   MISSING: .NET 8 SDK$([char]0x2014)install with: winget install -e --id Microsoft.DotNet.SDK.8" -ForegroundColor Yellow }
  }
  Show-Tool 'node' 'winget install -e --id OpenJS.NodeJS.LTS' { node --version }
  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  $vc = $null
  if (Test-Path $vswhere) { $vc = & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null }
  if ($vc) { Ok "VS C++ x64 tools: $(@($vc)[0])" } else { Write-Host "   MISSING: VS C++ x64 tools$([char]0x2014)install with: scripts\ci\homepc-tools.ps1 (Visual Studio 2022 Build Tools)" -ForegroundColor Yellow }
  if (Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.0.2*\x64\makeappx.exe" -ErrorAction SilentlyContinue) { Ok 'Windows 11 SDK (makeappx)' }
  else { Write-Host "   MISSING: Windows 11 SDK 22621/26100$([char]0x2014)install with: scripts\ci\homepc-tools.ps1" -ForegroundColor Yellow }
} catch {
  Warn "toolchain check stopped early: $($_.Exception.Message)"
}
$ErrorActionPreference = 'Stop'
Write-Host "   Install everything that is missing: $toolsHint"

Step 'Done'
Write-Host "   SSH login for remote builds: $($env:USERNAME)   (set NV_BUILD_SSH_USER to this on workpc if it differs)"
Write-Host "   Test from workpc:  ssh -i ~/.ssh/id_ed25519_nvbuild $($env:USERNAME)@<homepc-tailscale-ip> hostname"
