#!/usr/bin/env bash
# Test server ports for this CI runner: appends E2E_PORT (playwright.config.ts: PORT..PORT+3) and BDD_PORT
# (playwright.bdd.config.ts: PORT) to $GITHUB_ENV. Run it in every job step list that starts those servers.
#
# Why: the self-hosted Linux runners (names ending -a, -b, ...) are services on one host and share its network, so two
# Playwright jobs at once (two shards of one run, or two pull requests) collided on the default ports. A runner runs one job
# at a time, so each gets its own block of 10, chosen by the letter its name ends with: 4317 + 10 x (a=0, b=1, ...).
# A GitHub-hosted runner is alone on its VM and uses the first block, as do names without such an ending (with a warning).
# Local runs don't use this script: the default stays 4317.
set -euo pipefail

name=${RUNNER_NAME:-}
index=0
if [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  if [[ "$name" =~ -([a-z])$ ]]; then
    letters=abcdefghijklmnopqrstuvwxyz
    before=${letters%%"${BASH_REMATCH[1]}"*}
    index=${#before}
  else
    echo "::warning::runner name does not end in -<letter>: using the first port block, which another runner on the same host may also use (scripts/ci/e2e-ports.sh)"
  fi
fi

port=$((4317 + 10 * index))
{
  echo "E2E_PORT=$port"
  echo "BDD_PORT=$((port + 4))"
} >> "${GITHUB_ENV:?GITHUB_ENV not set (CI only)}"
echo "test ports: E2E_PORT=$port (to $((port + 3))), BDD_PORT=$((port + 4))"
