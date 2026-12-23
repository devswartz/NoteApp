<#
.SYNOPSIS
  Checks the Windows runner (the Windows runner PC, labels notivelo-win / notivelo-win-ui) before a build: fails fast with ONE list of
  everything that is missing. Installs nothing and changes nothing (scripts/ci/windows-runner-tools.ps1 installs, once, elevated).

.DESCRIPTION
  Run right after checkout and the bootstrap, from `shell: cmd` (works under any execution policy):

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ci\check-windows-runner.ps1 [-Arm64] [-Packaging] [-Inno]

  Always checked (docs/ci/self-hosted-rewrite.md, Windows runner):
    - Git with core.longpaths=true (global or system)
    - Visual Studio 2022 Build Tools with the C++ x64 tools (vswhere)
    - Windows SDK 10.0.22621 and 10.0.26100
    - rustup for the runner user (the jobs put Rust $RustToolchain and its targets in a per-runner RUSTUP_HOME, scripts/ci/rust-home.sh)
    - uniffi-bindgen-cs $BindgenTag (on PATH, or already built into the runner cache by self-hosted-env.sh)
    - .NET 8 SDK and the .NET 8 runtime, Node 22 or newer, gh
    - Smart App Control OFF (HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy VerifiedAndReputablePolicyState = 0): with it on,
      freshly built unsigned binaries (build scripts, test hosts) are blocked.
  -Arm64      also the ARM64 C++ tools, clang (the ARM64 cross-compile on x64)
  -Packaging  also makeappx.exe and signtool.exe from the Windows SDK (MSIX)
  -Inno       also Inno Setup 6 (ISCC.exe: the installer)
#>
[CmdletBinding()]
param(
  [switch]$Arm64,
  [switch]$Packaging,
  [switch]$Inno,
  [string]$RustToolchain = $(if ($env:RUST_TOOLCHAIN) { $env:RUST_TOOLCHAIN } else { '1.99.1' }),
  [string]$BindgenTag = $(if ($env:UNIFFI_BINDGEN_CS_TAG) { $env:UNIFFI_BINDGEN_CS_TAG } else { 'v0.12.0+v0.32.0' })
)
$ErrorActionPreference = 'Continue'
$missing = New-Object System.Collections.Generic.List[string]
# The job log is public and a path under the profile holds the account name: never print one as it is.
function Hide([string]$m) { if ($env:USERPROFILE) { $m -ireplace [regex]::Escape($env:USERPROFILE), '%USERPROFILE%' } else { $m } }
function Ok([string]$m) { Write-Host "ok:      $(Hide $m)" }
function Miss([string]$m) { Write-Host "MISSING: $(Hide $m)"; $missing.Add((Hide $m)) }
function Has([string]$cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

# The cargo bin of the runner user (rustup installs there; a service's PATH may not have it yet).
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if ((Test-Path $cargoBin) -and ($env:Path -notlike "*$cargoBin*")) { $env:Path = "$cargoBin;$env:Path" }

# ---- Git long paths ----
if (Has git) {
  $lp = (& git config --global core.longpaths); if ($lp -ne 'true') { $lp = (& git config --system core.longpaths) }
  if ($lp -eq 'true') { Ok 'git core.longpaths=true' } else { Miss 'git core.longpaths=true (git config --global core.longpaths true, as the runner user)' }
} else { Miss 'git' }

# ---- Visual Studio Build Tools (vswhere) ----
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (Test-Path $vswhere) {
  $vc = @('Microsoft.VisualStudio.Component.VC.Tools.x86.x64')
  if ($Arm64) { $vc += 'Microsoft.VisualStudio.Component.VC.Tools.ARM64' }
  foreach ($c in $vc) {
    $p = & $vswhere -products * -requires $c -property installationPath 2>$null | Select-Object -First 1
    if ($p) { Ok "VS component $c ($p)" } else { Miss "Visual Studio 2022 Build Tools component $c" }
  }
} else { Miss 'Visual Studio 2022 Build Tools (vswhere.exe not found)' }

# ---- clang (the ARM64 cross-compile: ring's C/asm for aarch64-pc-windows-msvc needs clang) ----
if ($Arm64) {
  if (Has clang) { Ok "clang ($((Get-Command clang).Source))" }
  else {
    $llvm = $null
    if (Test-Path $vswhere) {
      $p = & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Llvm.Clang -property installationPath 2>$null | Select-Object -First 1
      if ($p -and (Test-Path "$p\VC\Tools\Llvm\x64\bin\clang.exe")) { $llvm = "$p\VC\Tools\Llvm\x64\bin" }
    }
    if (-not $llvm -and (Test-Path "$env:ProgramFiles\LLVM\bin\clang.exe")) { $llvm = "$env:ProgramFiles\LLVM\bin" }
    if ($llvm) {
      # Found but not on PATH: put it on PATH for the job's later steps (no change to the host).
      if ($env:GITHUB_PATH) { Add-Content -Path $env:GITHUB_PATH -Value $llvm -Encoding utf8 }
      $env:Path = "$llvm;$env:Path"
      Ok "clang ($llvm\clang.exe, added to the job PATH)"
    } else { Miss 'clang (VS component Microsoft.VisualStudio.Component.VC.Llvm.Clang "C++ Clang tools for Windows", or winget install LLVM.LLVM)' }
  }
}

# ---- Windows SDKs ----
$kits = $null
try { $kits = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -ErrorAction Stop).KitsRoot10 } catch {}
if (-not $kits) { $kits = "${env:ProgramFiles(x86)}\Windows Kits\10\" }
foreach ($v in '10.0.22621.0', '10.0.26100.0') {
  if (Test-Path (Join-Path $kits "Include\$v\um\windows.h")) { Ok "Windows SDK $v" } else { Miss "Windows SDK $v (VS component Windows11SDK.$($v.Split('.')[2]))" }
}
if ($Packaging) {
  foreach ($t in 'makeappx.exe', 'signtool.exe') {
    $f = Get-ChildItem (Join-Path $kits 'bin') -Filter $t -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\x64\\' } | Select-Object -First 1
    if ($f) { Ok "$t ($($f.FullName))" } else { Miss "$t (Windows SDK, x64)" }
  }
}

# ---- Inno Setup ----
if ($Inno) {
  $iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $iscc -and (Has ISCC.exe)) { $iscc = (Get-Command ISCC.exe).Source }
  if ($iscc) { Ok "Inno Setup ($iscc)" } else { Miss 'Inno Setup 6 (ISCC.exe; winget install JRSoftware.InnoSetup)' }
}

# ---- Rust ----
# Only rustup itself: the jobs install the pinned toolchain and targets into a per-runner RUSTUP_HOME (scripts/ci/rust-home.sh,
# via self-hosted-env.sh), never into the user's own ~/.rustup.
$ru = $null
if (Has rustup) { $ru = (Get-Command rustup).Source }
elseif (Test-Path (Join-Path $env:USERPROFILE '.cargo\bin\rustup.exe')) { $ru = Join-Path $env:USERPROFILE '.cargo\bin\rustup.exe' }
if ($ru) { Ok "rustup ($ru); Rust $RustToolchain goes into the runner's own RUSTUP_HOME" } else { Miss 'rustup (winget install Rustlang.Rustup, as the runner user)' }

# ---- uniffi-bindgen-cs ----
$bgVer = ($BindgenTag -replace '^v', '').Split('+')[0]
$bg = Get-Command uniffi-bindgen-cs -ErrorAction SilentlyContinue | Select-Object -First 1
$cached = $null
if ($env:RUNNER_WORKSPACE) {
  $c = Join-Path $env:RUNNER_WORKSPACE "..\_nv-cache\uniffi-bindgen-cs\$($BindgenTag -replace '[^A-Za-z0-9.]', '_')\bin\uniffi-bindgen-cs.exe"
  if (Test-Path $c) { $cached = (Resolve-Path $c).Path }
}
$bgExe = if ($cached) { $cached } elseif ($bg) { $bg.Source } else { $null }
if ($bgExe) {
  $out = (& $bgExe --version 2>$null | Out-String).Trim()
  if ($out -match [regex]::Escape($bgVer)) { Ok "uniffi-bindgen-cs $out ($bgExe)" }
  else { Miss "uniffi-bindgen-cs $BindgenTag (found '$out' at $bgExe)" }
} else { Miss "uniffi-bindgen-cs $BindgenTag (scripts/ci/windows-runner-tools.ps1 -Only bindgen)" }

# ---- .NET ----
if (Has dotnet) {
  $sdks = @(& dotnet --list-sdks 2>$null)
  if ($sdks -match '^8\.0\.') { Ok ".NET SDK $(($sdks -match '^8\.0\.' | Select-Object -Last 1).Split(' ')[0])" } else { Miss '.NET 8 SDK (winget install Microsoft.DotNet.SDK.8)' }
  if (@(& dotnet --list-runtimes 2>$null) -match '^Microsoft\.NETCore\.App 8\.') { Ok '.NET 8 runtime' } else { Miss '.NET 8 runtime' }
} else { Miss '.NET 8 SDK (dotnet not found)' }

# ---- Node ----
if (Has node) {
  $nv = (& node --version)
  if ($nv -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22) { Ok "node $nv" } else { Miss "Node 22 or newer (found $nv)" }
} else { Miss 'Node 22 (winget install OpenJS.NodeJS.LTS)' }

# ---- gh ----
if (Has gh) { Ok ((& gh --version | Select-Object -First 1)) } else { Miss 'gh (winget install GitHub.cli)' }

# ---- Smart App Control ----
$sac = $null
try { $sac = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -Name VerifiedAndReputablePolicyState -ErrorAction Stop).VerifiedAndReputablePolicyState } catch {}
if ($null -eq $sac) { Ok 'Smart App Control: not present on this Windows (off)' }
elseif ($sac -eq 0) { Ok 'Smart App Control off (VerifiedAndReputablePolicyState=0)' }
else { Miss "Smart App Control OFF (HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy VerifiedAndReputablePolicyState is $sac, must be 0; Windows Security > App & browser control)" }

if ($missing.Count) {
  $list = ($missing | ForEach-Object { "  - $_" }) -join "`n"
  Write-Host "::error::the Windows runner is missing $($missing.Count) thing(s) (install once, elevated: scripts\ci\windows-runner-tools.ps1; docs/ci/self-hosted-rewrite.md):"
  Write-Host $list
  if ($env:GITHUB_STEP_SUMMARY) { [IO.File]::AppendAllText($env:GITHUB_STEP_SUMMARY, "### The Windows runner is missing:`n$list`n") }
  exit 1
}
Write-Host 'the Windows runner has everything this job needs'
