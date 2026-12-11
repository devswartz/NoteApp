<#
.SYNOPSIS
  Installs the Windows build/test toolchain of Notivelo on homepc (or any fresh Windows PC). Only what is missing.

.DESCRIPTION
  Run in an ELEVATED Windows PowerShell, once (re-runnable: present tools are skipped, nothing is reinstalled):

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ci\homepc-tools.ps1

  Derived from .github/workflows/windows.yml + windows-core.yml (rewrite/native) and crates/nv-core/build-windows.sh:
    git                       Git.Git (also gives Git Bash: build-windows.sh and remote-build.ps1 use bash)
    Rust 1.99.1               Rustlang.Rustup, then: rustup toolchain install 1.99.1, targets
                              x86_64-pc-windows-msvc and aarch64-pc-windows-msvc
    uniffi-bindgen-cs         cargo install uniffi-bindgen-cs --locked --git ... --tag v0.12.0+v0.32.0 (uniffi 0.32)
    .NET SDK 8.0.x            Microsoft.DotNet.SDK.8 (winget gives the newest 8.0.4xx; the apps target net8.0-windows10.0.19041.0)
    Visual Studio 2022 Build Tools with: VCTools workload (C++ x64/x86), ARM64 C++ tools (ring compiles C for
                              aarch64), Windows 11 SDK 22621 and 26100, ManagedDesktopBuildTools (MSBuild + .NET
                              desktop targets for the WinUI 3 app; Windows App SDK / Win2D / SDK BuildTools come
                              from NuGet on restore)
    node                      OpenJS.NodeJS.LTS (scripts/notices.mjs; the workflows use 22, workpc has 24)
    gh                        GitHub.cli (runner registration token for homepc-setup.ps1)
  Not installed: Inno Setup (only the hosted release job builds the installer).

  -Only <name,...> limits the run (git, rust, bindgen, dotnet, vs, node, gh). -WhatIf-style dry run: -Check.
  A reboot may be needed after Visual Studio (exit code 3010 is reported, not treated as an error).
#>
[CmdletBinding()]
param(
  [ValidateSet('git', 'rust', 'bindgen', 'dotnet', 'vs', 'node', 'gh')][string[]]$Only,
  [switch]$Check,
  [string]$RustToolchain = '1.99.1',
  [string]$BindgenTag = 'v0.12.0+v0.32.0'
)
$ErrorActionPreference = 'Continue'   # one failed tool must not stop the others
$did = New-Object System.Collections.Generic.List[string]
$failed = New-Object System.Collections.Generic.List[string]
function Step([string]$m) { Write-Host "`n== $m" -ForegroundColor Cyan }
function Ok([string]$m) { Write-Host "   ok: $m" }
function Warn([string]$m) { Write-Host "   WARNING: $m" -ForegroundColor Yellow }
function Want([string]$k) { return (-not $Only) -or ($Only -contains $k) }

$isElevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isElevated -and -not $Check) { Write-Host 'Run this in an elevated PowerShell (Run as administrator).' -ForegroundColor Red; exit 1 }
if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Write-Host 'winget not found (install "App Installer" from the Microsoft Store).' -ForegroundColor Red; exit 1 }

function Update-SessionPath {
  # Pick up PATH changes made by installers, plus the cargo bin dir.
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine'); $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($m, $u, "$env:USERPROFILE\.cargo\bin") | Where-Object { $_ }) -join ';'
}
Update-SessionPath

function Install-Winget([string]$Id, [string]$Override) {
  if ($Check) { Warn "would install $Id"; return $true }
  $a = @('install', '-e', '--id', $Id, '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
  if ($Override) { $a += @('--override', $Override) }
  Write-Host "   > winget $($a -join ' ')"
  & winget @a
  $rc = $LASTEXITCODE
  # 0 = installed; 0x8A15002B (-1978335189) = already installed / no applicable upgrade; 3010 = ok, reboot pending.
  if ($rc -eq 0 -or $rc -eq -1978335189) { $did.Add("winget install $Id"); Update-SessionPath; return $true }
  if ($rc -eq 3010) { $did.Add("winget install $Id (REBOOT needed)"); Warn 'reboot required to finish'; Update-SessionPath; return $true }
  $failed.Add("winget install $Id (exit $rc)"); Warn "winget install $Id failed (exit $rc)"; return $false
}

# ---- git ----
if (Want 'git') {
  Step 'git'
  if (Get-Command git -ErrorAction SilentlyContinue) { Ok (& git --version) } else { Install-Winget 'Git.Git' | Out-Null }
  if (Get-Command git -ErrorAction SilentlyContinue) { & git config --global core.longpaths true }
}

# ---- Visual Studio 2022 Build Tools (before Rust: rustc links with the MSVC linker) ----
if (Want 'vs') {
  Step 'Visual Studio 2022 Build Tools (C++ x64 + ARM64, Windows SDK 22621 + 26100, .NET desktop build tools)'
  $components = @(
    'Microsoft.VisualStudio.Workload.VCTools',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
    'Microsoft.VisualStudio.Component.Windows11SDK.22621',
    'Microsoft.VisualStudio.Component.Windows11SDK.26100',
    'Microsoft.VisualStudio.Workload.ManagedDesktopBuildTools'
  )
  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  $haveAll = $null
  if (Test-Path $vswhere) {
    $req = @(); foreach ($c in $components) { $req += @('-requires', $c) }
    $haveAll = & $vswhere -products * @req -property installationPath 2>$null | Select-Object -First 1
  }
  if ($haveAll) { Ok "all components present in $haveAll" }
  else {
    $addArgs = ($components | ForEach-Object { "--add $_" }) -join ' '
    $bt = $null
    if (Test-Path $vswhere) { $bt = & $vswhere -products Microsoft.VisualStudio.Product.BuildTools -version '[17.0,18.0)' -property installationPath 2>$null | Select-Object -First 1 }
    if ($bt -and -not $Check) {
      # Build Tools 2022 already there but incomplete: add the missing components in place.
      $setup = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\setup.exe"
      Write-Host "   > setup.exe modify --installPath `"$bt`" $addArgs --passive --norestart --includeRecommended"
      $p = Start-Process -FilePath $setup -ArgumentList "modify --installPath `"$bt`" $addArgs --passive --norestart --includeRecommended" -Wait -PassThru
      if ($p.ExitCode -in 0, 3010) { $did.Add('VS Build Tools 2022: added components'); if ($p.ExitCode -eq 3010) { Warn 'reboot required' } }
      else { $failed.Add("VS Build Tools modify (exit $($p.ExitCode))"); Warn "VS modify failed (exit $($p.ExitCode))" }
    } else {
      Install-Winget 'Microsoft.VisualStudio.2022.BuildTools' "--passive --norestart --wait $addArgs --includeRecommended" | Out-Null
    }
  }
}

# ---- Rust ----
if (Want 'rust') {
  Step "Rust $RustToolchain + targets"
  if (-not (Get-Command rustup -ErrorAction SilentlyContinue)) { Install-Winget 'Rustlang.Rustup' | Out-Null; Update-SessionPath }
  if (Get-Command rustup -ErrorAction SilentlyContinue) {
    $tcs = @(& rustup toolchain list 2>$null)
    if ($tcs -match "^$([regex]::Escape($RustToolchain))-") { Ok "toolchain $RustToolchain present" }
    elseif ($Check) { Warn "would run: rustup toolchain install $RustToolchain --profile minimal" }
    else { & rustup toolchain install $RustToolchain --profile minimal; if ($LASTEXITCODE -eq 0) { $did.Add("rustup toolchain install $RustToolchain") } else { $failed.Add('rustup toolchain install') } }
    if (-not $Check) { & rustup default $RustToolchain 2>$null | Out-Null }
    $have = @(& rustup target list --toolchain $RustToolchain --installed 2>$null)
    foreach ($t in 'x86_64-pc-windows-msvc', 'aarch64-pc-windows-msvc') {
      if ($have -contains $t) { Ok "target $t present" }
      elseif ($Check) { Warn "would run: rustup target add $t --toolchain $RustToolchain" }
      else { & rustup target add $t --toolchain $RustToolchain; if ($LASTEXITCODE -eq 0) { $did.Add("rustup target add $t") } else { $failed.Add("rustup target add $t") } }
    }
  } else { $failed.Add('rustup not available (open a new shell after the install and re-run)') }
}

# ---- uniffi-bindgen-cs ----
if (Want 'bindgen') {
  Step "uniffi-bindgen-cs $BindgenTag"
  # `cargo install --list` shows "uniffi-bindgen-cs v0.12.0+v0.32.0 (https://...#sha):" for git installs.
  $want = $BindgenTag
  $installed = $false
  if (Get-Command cargo -ErrorAction SilentlyContinue) {
    $list = @(& cargo "+$RustToolchain" install --list 2>$null)
    $installed = [bool]($list -match "^uniffi-bindgen-cs v$([regex]::Escape(($want -replace '^v', '').Split('+')[0]))")
  }
  if ($installed -and (Get-Command uniffi-bindgen-cs -ErrorAction SilentlyContinue)) { Ok 'already installed' }
  elseif (-not (Get-Command cargo -ErrorAction SilentlyContinue)) { Warn 'cargo not found: install Rust first (-Only rust), then re-run'; $failed.Add('uniffi-bindgen-cs (no cargo)') }
  elseif ($Check) { Warn "would run: cargo install uniffi-bindgen-cs --locked --git https://github.com/NordSecurity/uniffi-bindgen-cs --tag $BindgenTag" }
  else {
    & cargo "+$RustToolchain" install uniffi-bindgen-cs --locked --git https://github.com/NordSecurity/uniffi-bindgen-cs --tag $BindgenTag
    if ($LASTEXITCODE -eq 0) { $did.Add("cargo install uniffi-bindgen-cs --tag $BindgenTag") } else { $failed.Add('cargo install uniffi-bindgen-cs') }
  }
}

# ---- .NET SDK 8 ----
if (Want 'dotnet') {
  Step '.NET SDK 8.0.x'
  $sdks = @(); if (Get-Command dotnet -ErrorAction SilentlyContinue) { $sdks = @(& dotnet --list-sdks 2>$null) }
  if ($sdks -match '^8\.0\.') { Ok ($sdks -match '^8\.0\.' | Select-Object -First 1) } else { Install-Winget 'Microsoft.DotNet.SDK.8' | Out-Null }
}

# ---- node ----
if (Want 'node') {
  Step 'node (22 or newer)'
  $nv = ''; if (Get-Command node -ErrorAction SilentlyContinue) { $nv = (& node --version) }
  if ($nv -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22) { Ok $nv } else { Install-Winget 'OpenJS.NodeJS.LTS' | Out-Null }
}

# ---- gh ----
if (Want 'gh') {
  Step 'GitHub CLI'
  if (Get-Command gh -ErrorAction SilentlyContinue) { Ok (& gh --version | Select-Object -First 1) } else { Install-Winget 'GitHub.cli' | Out-Null }
}

Step 'Summary'
if ($did.Count) { $did | ForEach-Object { Write-Host "   did: $_" } } else { Write-Host '   nothing to do (everything present)' }
foreach ($f in $failed) { Warn "FAILED: $f" }
if ($did.Count -and -not $Check) { Write-Host '   Open a NEW shell so PATH changes apply (and reboot if a step said so).' }
if ($failed.Count) { exit 1 }
