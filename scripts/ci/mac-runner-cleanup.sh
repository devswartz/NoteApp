#!/bin/bash
# Disk cleanup of the self-hosted test Mac (docs/ci/mac-runner.md): run weekly by mac-runner.yml, or by hand.
# Leaves the newest simulator runtime and the runner itself alone.
set -u
echo "disk before:"; df -h / | tail -1
xcrun simctl shutdown all || true
xcrun simctl delete unavailable || true              # simulators of runtimes that are gone
rm -rf "$HOME/Library/Developer/Xcode/DerivedData"/* # builds here are always from scratch
rm -rf "$HOME/Library/Developer/Xcode/Archives"/*
rm -rf "$HOME/Library/Developer/CoreSimulator/Caches"/* 2>/dev/null || true
rm -rf "$HOME/Library/Logs/CoreSimulator"/* 2>/dev/null || true
# Old workspaces and the runner's own logs/diagnostics (older than 7 days).
find "$HOME/actions-runner/_diag" -type f -mtime +7 -delete 2>/dev/null || true
find "$HOME/actions-runner/_work/_temp" -mindepth 1 -maxdepth 1 -mtime +2 -exec rm -rf {} + 2>/dev/null || true
find "$(cd "$(dirname "$0")/../../.." 2>/dev/null && pwd)" -maxdepth 1 -name 'dd-bdd-*' -exec rm -rf {} + 2>/dev/null || true
brew cleanup -s 2>/dev/null || true
echo "disk after:"; df -h / | tail -1
