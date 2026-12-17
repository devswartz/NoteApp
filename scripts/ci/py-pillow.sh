#!/usr/bin/env bash
# Prints the path of a python3 that can `import PIL` (Pillow), for the look side-by-sides. The self-hosted Linux runners have
# python3 but no pip on PATH, and nothing may be installed system-wide (no sudo). In order:
#   1. python3 itself, when it already has Pillow;
#   2. a per-runner venv, ~/.cache/nv-ci/pillow-venv-<RUNNER_NAME> (created once, reused; per runner so the runners that share
#      $HOME never write the same venv at once);
#   3. python3 -m pip install --user pillow.
# Exit 1 (and a ::warning::) when none works: callers skip the side-by-sides, which are a look aid, not a gate.
#   PY="$(bash scripts/ci/py-pillow.sh)" && "$PY" docs/rewrite/look/side-by-side.py ...
set -uo pipefail
has_pil() { "$1" -c 'import PIL' >/dev/null 2>&1; }
SYS="$(command -v python3 || true)"
[ -n "$SYS" ] || { echo "::warning::py-pillow: no python3 on PATH" >&2; exit 1; }
if has_pil "$SYS"; then echo "$SYS"; exit 0; fi

VENV="${XDG_CACHE_HOME:-$HOME/.cache}/nv-ci/pillow-venv-${RUNNER_NAME:-local}"
if [ ! -x "$VENV/bin/python" ] || ! has_pil "$VENV/bin/python"; then
  rm -rf "$VENV"; mkdir -p "$(dirname "$VENV")"
  if "$SYS" -m venv "$VENV" >&2 2>&1 && "$VENV/bin/python" -m pip install --quiet --disable-pip-version-check pillow >&2; then :; else rm -rf "$VENV"; fi
fi
if [ -x "$VENV/bin/python" ] && has_pil "$VENV/bin/python"; then echo "$VENV/bin/python"; exit 0; fi

if "$SYS" -m pip --version >/dev/null 2>&1 && "$SYS" -m pip install --quiet --user --disable-pip-version-check pillow >&2 && has_pil "$SYS"; then
  echo "$SYS"; exit 0
fi
echo "::warning::py-pillow: could not get Pillow (no pip, no python3-venv/ensurepip on this runner); shots and side-by-sides skipped" >&2
exit 1
