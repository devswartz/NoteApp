# First step after checkout on Devon's self-hosted Windows runners (docs/ci/local-runners.md), before any `shell: bash` step.
# Run from `shell: cmd` (works under any execution policy):
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ci\self-hosted-bootstrap.ps1
#
# 1. Git Bash on PATH. Git for Windows can be a per-user install (the development PC: %LOCALAPPDATA%\Programs\Git) with only git\cmd on PATH,
#    so `shell: bash` fails with "bash: command not found". Adds Git's bin folder (bash.exe) to GITHUB_PATH. Never System32\bash.exe (WSL).
# 2. LF line endings in the checkout, like the hosted runners. Git for Windows defaults to core.autocrlf=true, which checks the
#    .sh scripts out with CRLF and breaks them. Sets core.autocrlf=false in the runner's checkout only (repo-local config) and
#    checks the files out again once. Devon's own git config is not changed.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'self-hosted') { throw 'self-hosted-bootstrap.ps1 is for self-hosted runners only' }

$bash = Get-Command bash.exe -All -ErrorAction SilentlyContinue | Where-Object { $_.Source -notmatch '\\System32\\' } | Select-Object -First 1
# The job log is public and a per-user Git install is under the profile (which holds the account name): hide that part.
function Hide([string]$p) { if ($env:USERPROFILE) { $p -ireplace [regex]::Escape($env:USERPROFILE), '%USERPROFILE%' } else { $p } }
if ($bash) {
  "bash: $(Hide $bash.Source)"
} else {
  $git = (Get-Command git.exe -ErrorAction Stop).Source            # ...\Git\cmd\git.exe
  $bin = Join-Path (Split-Path (Split-Path $git)) 'bin'             # ...\Git\bin
  if (-not (Test-Path (Join-Path $bin 'bash.exe'))) { throw "Git Bash not found (looked in $(Hide $bin), next to $(Hide $git))" }
  [IO.File]::AppendAllText($env:GITHUB_PATH, "$bin`n")
  "bash: $(Hide "$bin\bash.exe") (added to PATH for this job)"
}

Push-Location $env:GITHUB_WORKSPACE
try {
  if ((& git config --local core.autocrlf) -ne 'false') {
    & git config --local core.autocrlf false
    & git rm -r --cached -q .
    if ($LASTEXITCODE -ne 0) { throw 'git rm --cached failed' }
    & git reset --hard -q
    if ($LASTEXITCODE -ne 0) { throw 'git reset --hard failed' }
    'checkout: core.autocrlf=false set in this checkout, files checked out again with LF'
  } else { 'checkout: core.autocrlf=false (already)' }
} finally { Pop-Location }
