#!/usr/bin/env bash
# Installs only the BDD kit's packages (@cucumber/gherkin, @cucumber/messages, @cucumber/cucumber-expressions) into
# <dir>/node_modules, at the versions pinned by <dir>/package-lock.json, without the app's other dependencies:
# seconds instead of a full `npm ci`. Used by bdd.yml and the BDD lint in licences.yml. Does nothing if they resolve.
#
#   bash scripts/bdd/ci-deps.sh [dir]    (dir = a checkout with package-lock.json and scripts/bdd; default .)
set -euo pipefail
dir="${1:-.}"
cd "$dir"
if node --input-type=module -e "await import('@cucumber/gherkin'); await import('@cucumber/messages'); await import('@cucumber/cucumber-expressions')" 2>/dev/null; then
  echo "bdd deps: already installed"
  exit 0
fi
pkgs=$(node -e '
  const lock = require("./package-lock.json");
  for (const n of ["@cucumber/gherkin", "@cucumber/messages", "@cucumber/cucumber-expressions"]) {
    const p = lock.packages && lock.packages["node_modules/" + n];
    if (!p) { console.error("bdd deps: " + n + " is not in package-lock.json"); process.exit(1); }
    console.log(n + "@" + p.version);
  }')
tmp=$(mktemp -d)
echo '{"private":true}' > "$tmp/package.json"
# shellcheck disable=SC2086
(cd "$tmp" && npm install --no-save --no-package-lock --ignore-scripts --no-audit --no-fund $pkgs)
mkdir -p node_modules
cp -R "$tmp/node_modules/." node_modules/
rm -rf "$tmp"
echo "bdd deps:" $pkgs
