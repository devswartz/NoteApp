<#
.SYNOPSIS
  First step of every Windows job on the self-hosted runner (Devon's Home PC, labels notivelo-win-release for the desktop.yml builds, notivelo-win-ui for UI jobs):
  checks that the machine has what the job needs, prints EVERYTHING that is missing, and fails.

.DESCRIPTION
  Nothing is installed here. Fix a failure on the PC with scripts\ci\homepc-tools.ps1 (if the branch has it) or by hand.
  The list follows homepc-tools.ps1 (rewrite/native: Git, VS 2022 Build Tools, Rust 1.99.1, .NET 8, node, gh).

  Checks (-Need picks them; default = all except 'inno'):
    git       Git for Windows, `git config --global core.longpaths` = true
    vs        Visual Studio 2022 Build Tools (vswhere): VC.Tools.x86.x64, plus VC.Tools.ARM64 when -RustTargets has aarch64
    sdk       Windows 11 SDK 22621 and 26100 (Windows Kits\10\Include)
    rust      rustup, the -RustToolchain toolchain (default 1.99.1; 'any' = only rustc present) and every -RustTargets target
    dotnet    .NET SDK 8.0.x
    node      node 22 or newer
    gh        GitHub CLI
    makeappx  makeappx.exe (Windows SDK, MSIX packaging)
    signtool  signtool.exe (Windows SDK)
    inno      Inno Setup 6 (ISCC.exe), only for jobs that build the installer
    sac       Smart App Control off: HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy VerifiedAndReputablePolicyState = 0

  The script runs from the checked-out repo, so it is the first step after actions/checkout.

.EXAMPLE
  pwsh -NoProfile -File scripts/ci/check-windows-runner.ps1 -Need git,vs,sdk,rust,dotnet,node,signtool,inno,sac
#>
[CmdletBinding()]
param(
  [ValidateSet('git', 'vs', 'sdk', 'rust', 'dotnet', 'node', 'gh', 'makeappx', 'signtool', 'inno', 'sac')]
  [string[]]$Need = @('git', 'vs', 'sdk', 'rust', 'dotnet', 'node', 'gh', 'makeappx', 'signtool', 'sac'),
  [string]$RustToolchain = '1.99.1',
  [string[]]$RustTargets = @('x86_64-pc-windows-msvc', 'aarch64-pc-windows-msvc')
)
$ErrorActionPreference = 'Continue'
$missing = New-Object System.Collections.Generic.List[string]
function Want([string]$k) { return $Need -contains $k }
function Ok([string]$m) { Write-Host "ok:      $m" }
function Miss([string]$m) { Write-Host "MISSING: $m" -ForegroundColor Red; $missing.Add($m) }
function Has([string]$c) { return [bool](Get-Command $c -ErrorAction SilentlyContinue) }
$pf86 = ${env:ProgramFiles(x86)}
$kits = Join-Path $pf86 'Windows Kits\10'
try { $kr = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -ErrorAction Stop).KitsRoot10; if ($kr) { $kits = $kr.TrimEnd('\') } } catch {}

Write-Host "Windows runner check on $env:COMPUTERNAME (needs: $($Need -join ', '))"

if (Want 'git') {
  if (Has 'git') {
    Ok (& git --version)
    $lp = (& git config --global core.longpaths 2>$null)
    if ($lp -eq 'true') { Ok 'git core.longpaths = true' } else { Miss 'git config --global core.longpaths true (long paths are off)' }
  } else { Miss 'Git for Windows (winget install Git.Git)' }
}

# bash: several actions (dtolnay/rust-toolchain, rust-cache, ...) run steps with shell: bash, and a service runner may not have
# Git\bin on PATH. Git for Windows ships bash.exe, so put its folder first on PATH for the rest of the job (GITHUB_PATH). Not
# Git\usr\bin: its GNU link.exe/find/sort would shadow MSVC and Windows tools. Fail only when Git for Windows has no bash.exe.
# (C:\Windows\System32\bash.exe is the WSL launcher, not what the actions need.)
$gitBash = Join-Path $env:ProgramFiles 'Git\bin\bash.exe'
if (-not (Test-Path $gitBash)) {
  # A per-user or non-default install: <root>\cmd\git.exe on PATH -> <root>\bin\bash.exe
  $g = Get-Command git -ErrorAction SilentlyContinue
  if ($g) { $alt = Join-Path (Split-Path (Split-Path $g.Source -Parent) -Parent) 'bin\bash.exe'; if (Test-Path $alt) { $gitBash = $alt } }
}
if (Test-Path $gitBash) {
  $gitBashDir = Split-Path $gitBash -Parent
  if ($env:GITHUB_PATH) { Add-Content -Path $env:GITHUB_PATH -Value $gitBashDir -Encoding utf8 }
  $env:PATH = "$gitBashDir;$env:PATH"
  Ok "bash OK: $gitBash (its folder is on PATH for the rest of the job)"
} else { Miss "bash MISSING: $gitBash not found (reinstall Git for Windows with its bash)" }

if (Want 'vs') {
  $vswhere = Join-Path $pf86 'Microsoft Visual Studio\Installer\vswhere.exe'
  if (-not (Test-Path $vswhere)) { Miss 'Visual Studio 2022 Build Tools (vswhere.exe not found)' }
  else {
    $comps = @('Microsoft.VisualStudio.Component.VC.Tools.x86.x64')
    if ($RustTargets -match '^aarch64') { $comps += 'Microsoft.VisualStudio.Component.VC.Tools.ARM64' }
    foreach ($c in $comps) {
      $p = & $vswhere -products * -version '[17.0,18.0)' -requires $c -property installationPath 2>$null | Select-Object -First 1
      if ($p) { Ok "VS 2022 component $c" } else { Miss "VS 2022 Build Tools component $c (C++ x64$(if ($c -match 'ARM64') { ' + ARM64' }) tools)" }
    }
  }
}

if (Want 'sdk') {
  foreach ($v in '22621', '26100') {
    $d = Get-ChildItem (Join-Path $kits 'Include') -Directory -Filter "10.0.$v.*" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($d) { Ok "Windows SDK $v" } else { Miss "Windows 11 SDK $v (VS component Microsoft.VisualStudio.Component.Windows11SDK.$v)" }
  }
}

if (Want 'rust') {
  if (-not (Has 'rustup')) {
    # A service runner may not have the user's cargo bin on PATH: look in the usual places and add it for the job.
    $cands = @((Join-Path $env:USERPROFILE '.cargo\bin'), 'C:\Users\devsw\.cargo\bin', "$env:CARGO_HOME\bin",'C:\cargo\bin', 'C:\Rust\.cargo\bin') + @(Get-ChildItem 'C:\Users' -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName '.cargo\bin' })
    Write-Host "rustup not on PATH (USERPROFILE=$env:USERPROFILE, CARGO_HOME=$env:CARGO_HOME, user=$env:USERNAME); looked in: $($cands -join '; ')"
    $cb = $cands | Where-Object { Test-Path (Join-Path $_ 'rustup.exe') } | Select-Object -First 1
    if ($cb) {
      if ($env:GITHUB_PATH) { Add-Content -Path $env:GITHUB_PATH -Value $cb -Encoding utf8 }
      $env:PATH = "$cb;$env:PATH"
      Ok "rustup OK: $cb\rustup.exe (folder added to the job PATH)"
    }
  }
  if (-not (Has 'rustup')) { Miss 'rustup (winget install Rustlang.Rustup)' }
  else {
    # 'none': only rustup itself. The jobs install their toolchain and targets into a per-runner RUSTUP_HOME (scripts/ci/rust-home.sh),
    # so the user's own toolchains are not required (and never changed).
    if ($RustToolchain -eq 'none') { Ok "rustup: $((Get-Command rustup).Source)" }
    elseif ($RustToolchain -eq 'any') { if (Has 'rustc') { Ok (& rustc --version) } else { Miss 'a Rust toolchain (rustup default stable)' } }
    else {
      $tcs = @(& rustup toolchain list 2>$null)
      if ($tcs -match "^$([regex]::Escape($RustToolchain))-") {
        Ok "Rust $RustToolchain"
        $have = @(& rustup target list --toolchain $RustToolchain --installed 2>$null)
        foreach ($t in $RustTargets) { if ($have -contains $t) { Ok "Rust target $t" } else { Miss "rustup target add $t --toolchain $RustToolchain" } }
      } else { Miss "Rust toolchain $RustToolchain (rustup toolchain install $RustToolchain --profile minimal)" }
    }
  }
}

if (Want 'dotnet') {
  $sdks = @(); if (Has 'dotnet') { $sdks = @(& dotnet --list-sdks 2>$null) }
  $s8 = $sdks | Where-Object { $_ -match '^8\.0\.' } | Select-Object -First 1
  if ($s8) { Ok ".NET SDK $s8" } else { Miss '.NET 8 SDK (winget install Microsoft.DotNet.SDK.8)' }
}

if (Want 'node') {
  $nv = ''; if (Has 'node') { $nv = (& node --version) }
  if ($nv -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22) { Ok "node $nv" } else { Miss "Node 22 or newer (found: '$nv'; winget install OpenJS.NodeJS.LTS)" }
}

if (Want 'gh') { if (Has 'gh') { Ok (& gh --version | Select-Object -First 1) } else { Miss 'GitHub CLI gh (winget install GitHub.cli)' } }

foreach ($tool in 'makeappx', 'signtool') {
  if (Want $tool) {
    # Any \x64\ folder under Windows Kits\10\bin (versioned or not), newest first; its folder goes on PATH for the later steps.
    $f = Get-ChildItem (Join-Path $kits 'bin') -Filter "$tool.exe" -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\x64\\' } | Sort-Object FullName -Descending | Select-Object -First 1
    if ($f) {
      if ($env:GITHUB_PATH) { Add-Content -Path $env:GITHUB_PATH -Value $f.DirectoryName -Encoding utf8 }
      $env:PATH = "$($f.DirectoryName);$env:PATH"
      Ok "$($f.FullName) (folder added to the job PATH)"
    } elseif (Has "$tool.exe") { Ok "$tool.exe on PATH" } else { Miss "$tool.exe (Windows 11 SDK, an x64 folder under $kits\bin)" }
  }
}

if (Want 'inno') {
  $iscc = @((Join-Path $pf86 'Inno Setup 6\ISCC.exe'), (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($iscc) { Ok $iscc } elseif (Has 'ISCC.exe') { Ok 'ISCC.exe on PATH' } else { Miss 'Inno Setup 6 (winget install JRSoftware.InnoSetup)' }
}

if (Want 'sac') {
  $v = $null
  try { $v = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -Name VerifiedAndReputablePolicyState -ErrorAction Stop).VerifiedAndReputablePolicyState } catch {}
  if ($null -eq $v) { Miss 'Smart App Control state unreadable (HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy VerifiedAndReputablePolicyState); it must be 0 (off)' }
  elseif ($v -eq 0) { Ok 'Smart App Control is off' }
  else { Miss "Smart App Control is on or in evaluation (VerifiedAndReputablePolicyState = $v, must be 0): it blocks freshly built unsigned exes" }
}

Write-Host ''
if ($missing.Count) {
  Write-Host "$($missing.Count) thing(s) missing on this runner:" -ForegroundColor Red
  $missing | ForEach-Object { Write-Host "  - $_" }
  if ($env:GITHUB_ACTIONS -eq 'true') { Write-Host "::error title=Windows runner is not ready::$($missing.Count) missing: $($missing -join '; ')" }
  exit 1
}
Write-Host 'The Windows runner has everything this job needs.'
