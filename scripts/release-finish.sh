#!/usr/bin/env bash
# Second half of a release (.github/workflows/release-finish.yml, started by release.yml; docs/RELEASING.md). Follows the app builds the release
# started, publishes the GitHub release once its installers are in, records what each target shipped, and writes the
# release summary: one row per target.
#
# Environment (from release.yml): GH_TOKEN, GH_REPO, TAG, NATIVE_SHA, PLAN_WINDOWS / PLAN_APPLE / PLAN_ANDROID,
# STORE_WINDOWS / STORE_APPLE (true|false), RUN_DESKTOP / RUN_APPLE / RUN_MOBILE (run ids, empty = not started),
# STORE_BLOCKED (true: the Windows BDD gate stopped the planned Microsoft Store submission),
# RUN_RELEASE (the Release run: its promote and verify jobs are the web row), PREV_LATEST (the tag that was Latest before), TIMEOUT_MIN (default 300),
# START_WAIT_MIN (default 15: how long a planned build without a run id is looked for), APPLE_START_WAIT_MIN (default 180:
# the Apple build starts only after the Apple BDD, which may first wait for a sleeping Mac),
# DRY_RUN=1 (read only: no publish, no tags), GITHUB_STEP_SUMMARY (else stdout).
# FOLLOW (default all): no-apple = everything but the Apple build, which another job follows (release-finish.yml's
# "Apple build results": the release runner is a single runner, so the Apple build, started after the Apple BDD, can't
# start while this job holds it); apple = only the Apple build (its rows and tags; no publish, no web/Windows rows).
#
# Publishing: only when a target with installers (Windows, Android) built. The draft is published as Latest when Desktop's
# "Draft release" job succeeded, or for an Android-only release when Android succeeded. Files the new release lacks are first
# copied from the previous Latest release (e.g. Notivelo.apk on a Windows-only release, the desktop installers and
# latest.json on an Android-only one), so the website's download mirror and the desktop updater always find a full set.
# A server-only or Apple-only release was already published (not Latest) by the tag job: downloads don't change.
#
# Downloads host (docs/DOWNLOADS.md): before the release becomes Latest, its files go to https://downloads.notiveloapp.com
# (scripts/publish-downloads.sh; R2 bucket notivelo-downloads), which the installed apps update from and the website links
# to. latest.json names files there, so without that copy the release is NOT published. Needs DOWNLOADS_S3_ENDPOINT,
# DOWNLOADS_ACCESS_KEY_ID, DOWNLOADS_SECRET_ACCESS_KEY (release-finish.yml passes them from the repo's vars and secrets).
#
# Records (lightweight tags, created through the API; never moved):
#   native-<target>-vX.Y.Z -> the native commit the target was built from (NATIVE_SHA), when its build succeeded
#   store-<target>-vX.Y.Z  -> the same commit, when the store submission succeeded (windows: Microsoft Store; apple: App Store)
# scripts/release-plan.mjs compares against them on the next release.
set -uo pipefail

: "${TAG:?}" "${GH_REPO:?}"
VERSION="${TAG#v}"
TIMEOUT_MIN="${TIMEOUT_MIN:-300}"
START_WAIT_MIN="${START_WAIT_MIN:-15}"
APPLE_START_WAIT_MIN="${APPLE_START_WAIT_MIN:-180}"
FOLLOW="${FOLLOW:-all}"
APPLE_ELSEWHERE=""
case "$FOLLOW" in
  all) ;;
  no-apple) [ "${PLAN_APPLE:-false}" = true ] || [ "${STORE_APPLE:-false}" = true ] && APPLE_ELSEWHERE=1; PLAN_APPLE=false; STORE_APPLE=false ;;
  apple) PLAN_WINDOWS=false; PLAN_ANDROID=false; STORE_WINDOWS=false; RUN_RELEASE="" ;;
  *) echo "::error::FOLLOW '$FOLLOW' is not all, no-apple or apple"; exit 1 ;;
esac
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
DRY="${DRY_RUN:-}"
started=$(date +%s)

declare -A RUN=([desktop]="${RUN_DESKTOP:-}" [apple]="${RUN_APPLE:-}" [mobile]="${RUN_MOBILE:-}" [release]="${RUN_RELEASE:-}")

# A build the release started (or is still about to start: the Apple build waits for the Apple BDD) whose run id isn't
# known: look it up by workflow and tag, on every pass of the follow loop below, for up to START_WAIT_MIN
# (APPLE_START_WAIT_MIN for Apple) minutes. Until then the target counts as not done; publishing waits only for desktop.
find_run() { # find_run <workflow file>
  # Filtered here, not with --branch: GitHub's branch filter misses runs still queued for a concurrency group.
  gh run list --repo "$GH_REPO" --workflow "$1" --event workflow_dispatch --limit 30 --json databaseId,headBranch     -q "[.[] | select(.headBranch == \"$TAG\")][0].databaseId // empty" 2>/dev/null
}
declare -A WF=([desktop]=desktop.yml [apple]=apple-release.yml [mobile]=mobile.yml)
declare -A PLANNED=([desktop]="${PLAN_WINDOWS:-false}" [apple]="${PLAN_APPLE:-false}" [mobile]="${PLAN_ANDROID:-false}")
declare -A WAIT_MIN=([desktop]="$START_WAIT_MIN" [apple]="$APPLE_START_WAIT_MIN" [mobile]="$START_WAIT_MIN")
declare -A GAVE_UP=()
lookup() { # lookup <key>: find a planned build's run id, or give up on it after its wait
  local k="$1"
  [ "${PLANNED[$k]}" = true ] && [ -z "${RUN[$k]}" ] && [ -z "${GAVE_UP[$k]:-}" ] || return 0
  RUN[$k]=$(find_run "${WF[$k]}")
  if [ -n "${RUN[$k]}" ]; then
    echo "Found the ${WF[$k]} run of $TAG: ${RUN[$k]}"
  elif [ $(( $(date +%s) - started )) -gt $(( WAIT_MIN[$k] * 60 )) ]; then
    GAVE_UP[$k]=1
    echo "::warning::no ${WF[$k]} run of $TAG after ${WAIT_MIN[$k]} minutes; not waiting for it"
  fi
}
declare -A JOBS STATUS URL

refresh() { # refresh <key>: STATUS[key]=status/conclusion, JOBS[key]=lines "name|conclusion" (steps as "name > step|conclusion")
  local k="$1" id="${RUN[$1]}"
  [ -n "$id" ] || return 0
  local j
  # gh's built-in jq (-q): line 1 status/conclusion, line 2 the URL, then one line per job and per step.
  j=$(gh run view "$id" --repo "$GH_REPO" --json status,conclusion,url,jobs \
      -q '"\(.status)/\(.conclusion)", .url, (.jobs[] | "\(.name)|\(.conclusion)", (.name as $n | .steps[]? | "\($n) > \(.name)|\(.conclusion)"))' 2>/dev/null) || return 0
  STATUS[$k]=$(sed -n 1p <<<"$j")
  URL[$k]=$(sed -n 2p <<<"$j")
  JOBS[$k]=$(sed -n '3,$p' <<<"$j")
}
done_() { # a build is done when it completed, or when there is none to wait for (not planned, or given up on)
  if [ -z "${RUN[$1]:-}" ]; then [ "$1" = release ] || [ "${PLANNED[$1]}" != true ] || [ -n "${GAVE_UP[$1]:-}" ]; return; fi
  [[ "${STATUS[$1]:-}" == completed/* ]]
}
not_started() { [ "${PLANNED[$1]}" = true ] && [ -z "${RUN[$1]}" ]; }
job() { # job <key> <name regex>: conclusion of the first matching job/step, or "not run"
  local line
  line=$(grep -E "^($2)\|" <<<"${JOBS[$1]:-}" | head -1)
  [ -n "$line" ] && echo "${line##*|}" || echo "not run"
}
mark() { case "$1" in success) echo "✅ success" ;; failure|cancelled|timed_out|startup_failure) echo "❌ $1" ;; skipped) echo "⏭️ skipped" ;; "not run"|"") echo "—" ;; *) echo "$1" ;; esac; }

tag_ref() { # tag_ref <name>: create a lightweight tag at NATIVE_SHA (no-op if it exists)
  local name="$1"
  [ -n "${NATIVE_SHA:-}" ] || { echo "::warning::no native commit; $name not recorded"; return; }
  if gh api "repos/$GH_REPO/git/ref/tags/$name" >/dev/null 2>&1; then echo "$name already exists"; return; fi
  if [ -n "$DRY" ]; then echo "[dry run] would tag $name -> ${NATIVE_SHA::7}"; return; fi
  gh api -X POST "repos/$GH_REPO/git/refs" -f ref="refs/tags/$name" -f sha="$NATIVE_SHA" >/dev/null \
    && echo "Recorded $name -> ${NATIVE_SHA::7}" || echo "::warning::could not create tag $name"
}

published=""
mirrored=""
# mirror: copy the release's downloads (this version's files, the newest installer of each kind, latest.json) to the
# downloads host and check that the public feed answers with this version. Sets mirrored; returns 1 on failure.
mirror() {
  if [ -z "${DOWNLOADS_S3_ENDPOINT:-}" ] || [ -z "${DOWNLOADS_ACCESS_KEY_ID:-}" ] || [ -z "${DOWNLOADS_SECRET_ACCESS_KEY:-}" ]; then
    mirrored="not configured (DOWNLOADS_S3_ENDPOINT / DOWNLOADS_ACCESS_KEY_ID / DOWNLOADS_SECRET_ACCESS_KEY)"
    return 1
  fi
  local names sel dir feed_version
  names=$(gh release view "$TAG" --repo "$GH_REPO" --json assets -q '.assets[].name') || { mirrored="could not list the assets"; return 1; }
  sel=$(bash scripts/publish-downloads.sh select "$VERSION" <<<"$names")
  echo "Downloads host: mirroring $(wc -l <<<"$sel") files: $(tr '\n' ' ' <<<"$sel")"
  dir=$(mktemp -d)
  while read -r a; do
    [ -n "$a" ] || continue
    gh release download "$TAG" --repo "$GH_REPO" -p "$a" -D "$dir" --clobber || { mirrored="could not download $a"; rm -rf "$dir"; return 1; }
  done <<<"$sel"
  feed_version=$(node -p 'require(process.argv[1]).version' "$dir/latest.json" 2>/dev/null || true)
  if ! bash scripts/publish-downloads.sh upload "$dir" "$TAG" --latest; then mirrored="upload failed"; rm -rf "$dir"; return 1; fi
  rm -rf "$dir"
  if [ -n "$feed_version" ] && ! bash scripts/publish-downloads.sh check "$feed_version"; then
    mirrored="uploaded, but the public latest/latest.json does not answer $feed_version"
    return 1
  fi
  mirrored="latest/ is $VERSION (feed ${feed_version:-none})"
}
publish() {
  local installers_ok=false
  if [ "${PLAN_WINDOWS:-false}" = true ]; then
    [ "$(job desktop 'Draft release')" = success ] && installers_ok=true
  elif [ "${PLAN_ANDROID:-false}" = true ]; then
    [ "$(job mobile 'android.*')" = success ] && installers_ok=true
  fi
  local draft
  draft=$(gh release view "$TAG" --repo "$GH_REPO" --json isDraft -q .isDraft 2>/dev/null || echo missing)
  if [ "$draft" != true ]; then published="already published ($draft)"; return; fi
  if [ "$installers_ok" != true ]; then
    published="NOT published: the installer build failed (the draft $TAG stays; fix and re-run, or publish by hand)"
    echo "::error::$published"
    return
  fi
  # Carry over files the new release lacks from the previous Latest release.
  if [ -n "${PREV_LATEST:-}" ] && [ "$PREV_LATEST" != "$TAG" ]; then
    local have want missing dir
    have=$(gh release view "$TAG" --repo "$GH_REPO" --json assets -q '.assets[].name')
    want=$(gh release view "$PREV_LATEST" --repo "$GH_REPO" --json assets -q '.assets[].name' 2>/dev/null || true)
    missing=$(comm -13 <(sort <<<"$have") <(sort <<<"$want") | grep -v '^$' || true)
    if [ -n "$missing" ]; then
      echo "Carrying over from $PREV_LATEST: $(tr '\n' ' ' <<<"$missing")"
      if [ -z "$DRY" ]; then
        dir=$(mktemp -d)
        while read -r a; do gh release download "$PREV_LATEST" --repo "$GH_REPO" -p "$a" -D "$dir" --clobber; done <<<"$missing"
        gh release upload "$TAG" --repo "$GH_REPO" "$dir"/* --clobber
        rm -rf "$dir"
      fi
    fi
  fi
  if [ -n "$DRY" ]; then published="[dry run] would copy $TAG to the downloads host and publish it as Latest"; return; fi
  # The downloads host first: latest.json (on GitHub and there) names files on it.
  if ! mirror; then
    published="NOT published: downloads host $mirrored (the draft $TAG stays; fix and re-run this workflow)"
    echo "::error::$published"
    return
  fi
  echo "::notice::Downloads host: $mirrored"
  if gh release edit "$TAG" --repo "$GH_REPO" --draft=false --latest >/dev/null; then
    published="published as Latest at $(date -u +%H:%M:%SZ)"
    echo "::notice::RELEASE PUBLISHED: $TAG is Latest (GitHub and https://downloads.notiveloapp.com/latest/)."
  else
    published="publishing FAILED"
    echo "::error::could not publish $TAG"
  fi
}

# ---- follow the builds ----
for k in desktop apple mobile; do lookup "$k"; done
for k in desktop apple mobile release; do refresh "$k"; done
publish_due() { [ "${PLAN_WINDOWS:-false}" = true ] || [ "${PLAN_ANDROID:-false}" = true ]; }
while :; do
  if publish_due && [ -z "$published" ] && done_ desktop && done_ mobile; then publish; fi
  if done_ desktop && done_ apple && done_ mobile && done_ release; then break; fi
  if [ $(( $(date +%s) - started )) -gt $(( TIMEOUT_MIN * 60 )) ]; then
    echo "::warning::stopped following the builds after $TIMEOUT_MIN minutes; see their runs"
    break
  fi
  sleep 60
  for k in desktop apple mobile; do lookup "$k"; done
  for k in desktop apple mobile release; do done_ "$k" || refresh "$k"; done
done
if publish_due && [ -z "$published" ]; then published="NOT published: the builds did not finish in time"; fi

# ---- records ----
if [ "${PLAN_WINDOWS:-false}" = true ] && [ "$(job desktop 'Windows native installer.*')" = success ]; then tag_ref "native-windows-v$VERSION"; fi
if [ "${PLAN_APPLE:-false}" = true ] && [ "$(job apple 'Native iOS \+ Mac.*')" = success ]; then tag_ref "native-apple-v$VERSION"; fi
if [ "${PLAN_ANDROID:-false}" = true ] && [ "$(job mobile 'android.*')" = success ]; then tag_ref "native-android-v$VERSION"; fi
if [ "${STORE_WINDOWS:-false}" = true ] && [ "$(job desktop 'Microsoft Store submission.*')" = success ]; then tag_ref "store-windows-v$VERSION"; fi
if [ "${STORE_APPLE:-false}" = true ] && [ "$(job apple 'App Store submit / Submit iOS')" = success ] && [ "$(job apple 'App Store submit / Submit macOS')" = success ]; then
  tag_ref "store-apple-v$VERSION"
fi

# ---- summary ----
row() { echo "| $1 | $2 | $3 |" >> "$SUMMARY"; }
link() { [ -n "${URL[$1]:-}" ] && echo "[run](${URL[$1]})" || echo ""; }
{
  echo
  echo "### Results for $TAG"
  echo
  echo "| Target | Result | Details |"
  echo "|---|---|---|"
} >> "$SUMMARY"
if [ "$FOLLOW" != apple ]; then
[ -n "${RUN_RELEASE:-}" ] && { PROMOTE=$(job release 'promote image'); VERIFY=$(job release 'verify prod'); }
row "Web / server (prod)" "$(mark "${PROMOTE:-}")" "image promoted; prod health check: $(mark "${VERIFY:-}") $(link release)"
if [ "${PLAN_WINDOWS:-false}" = true ]; then
  if not_started desktop; then row "Windows installer + portable" "❌ not started" "no desktop.yml run of $TAG found"
  else row "Windows installer + portable" "$(mark "$(job desktop 'Windows native installer.*')")" "$(link desktop)"; fi
  row "Desktop (Tauri macOS dmg, Windows) + auto-update" "$(mark "$(job desktop 'Draft release')")" "Tauri: macOS $(mark "$(job desktop 'macOS \(universal\)')"), Windows $(mark "$(job desktop 'Windows \(x64\)')")"
else
  row "Windows" "⏭️ not built" "unchanged since its last release"
fi
if [ "${STORE_WINDOWS:-false}" = true ]; then
  # A planned submission that didn't succeed is a failure (❌ turns the run red), whatever the reason: a skipped or missing
  # job (the gate, a failed Store package) must not pass as installers only.
  store_result=$(job desktop 'Microsoft Store submission.*')
  if [ "$store_result" = success ]; then
    row "Microsoft Store" "$(mark success)" "committed and followed to PreProcessing (see the Desktop run's summary)"
  elif [ "${STORE_BLOCKED:-}" = true ]; then
    row "Microsoft Store" "❌ not submitted" "the Windows BDD gate did not pass (job bdd windows); re-run the failed jobs after fixing it"
  else
    row "Microsoft Store" "❌ not submitted" "submission job: ${store_result:-still running}; see the Desktop run, re-run its failed jobs, then these $(link desktop)"
  fi
else
  row "Microsoft Store" "⏭️ not submitted" "$([ "${STORE:-false}" = true ] && echo 'unchanged since its last Store submission' || echo 'not a store release')"
fi
fi # FOLLOW != apple
if [ "${PLAN_APPLE:-false}" = true ]; then
  if not_started apple; then
    row "TestFlight iOS + Mac" "❌ not started" "no apple-release.yml run of $TAG within $APPLE_START_WAIT_MIN min (Apple BDD still waiting for a Mac?); it may still start later"
  else
  row "TestFlight iOS" "$(mark "$(job apple 'Native iOS \+ Mac.* > iPhone/iPad archive, check and upload')")" "$(link apple)"
  row "TestFlight Mac" "$(mark "$(job apple 'Native iOS \+ Mac.* > Mac archive, check and upload')")" ""
  fi
elif [ -n "$APPLE_ELSEWHERE" ]; then
  row "Apple (TestFlight, App Store)" "⏩ followed separately" "see the job \"Apple build results\" of this run (it starts after the Apple BDD)"
else
  row "Apple (TestFlight)" "⏭️ not built" "unchanged since its last release"
fi
if [ -n "$APPLE_ELSEWHERE" ]; then :
elif [ "${STORE_APPLE:-false}" = true ]; then
  row "App Store iOS" "$(mark "$(job apple 'App Store submit / Submit iOS')")" "submitted for review, released automatically after approval"
  row "App Store Mac" "$(mark "$(job apple 'App Store submit / Submit macOS')")" ""
else
  row "App Store iOS + Mac" "⏭️ not submitted" "$([ "${STORE:-false}" = true ] && echo 'unchanged since its last App Store submission' || echo 'not a store release')"
fi
if [ "$FOLLOW" != apple ]; then
if [ "${PLAN_ANDROID:-false}" = true ]; then
  row "Android (APK)" "$(mark "$(job mobile 'android.*')")" "$(link mobile)"
else
  row "Android" "⏭️ not built" "unchanged since its last release"
fi
if publish_due; then
  row "GitHub release + downloads host" "${published:-?}" "https://downloads.notiveloapp.com/latest/: ${mirrored:-not copied}"
else
  row "GitHub release + downloads host" "published, not Latest" "no installer built: downloads unchanged"
fi
fi # FOLLOW != apple

# Fail the job when something the release planned failed, so the Release run shows it.
failed=$(grep -E '\| ❌|NOT published|FAILED' "$SUMMARY" 2>/dev/null | wc -l)
[ "$SUMMARY" = /dev/stdout ] && failed=0
if [ "$failed" -gt 0 ]; then echo "::error::$failed target(s) failed; see the summary"; exit 1; fi
exit 0
