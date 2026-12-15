#!/bin/bash
# Signing on the self-hosted GUI Mac (buildmac2014-ui, user devonswartzentruber), per job, nothing left behind.
#   bash scripts/ci/apple-signing.sh setup     after apple-xcode.sh, before any archive
#   bash scripts/ci/apple-signing.sh cleanup   last step, `if: always()`
#
# setup:
#   - a temporary keychain $RUNNER_TEMP/nv-sign-<run>-<attempt>-<job>.keychain-db with a random password, put first in the
#     user's search list AND made the default keychain for the job, so a development certificate that Xcode creates
#     (-allowProvisioningUpdates) lands there and not in Devon's login keychain. The previous default keychain and search
#     list are saved in $RUNNER_TEMP and put back by cleanup;
#   - imports APPLE_DEV_CERTIFICATE (base64 .p12, optional) + APPLE_DEV_CERTIFICATE_PASSWORD into it; exports DEV_CERT_SERIAL
#     when it holds a valid development identity (the revoke step leaves that certificate alone);
#   - writes the App Store Connect key (ASC_KEY_P8, ASC_KEY_ID) to $RUNNER_TEMP/nv-asc/AuthKey_<id>.p8 (mode 600) and
#     exports ASC_KEY_PATH. Nothing secret is printed.
# cleanup: deletes the keychain, restores the default keychain and the search list, removes the key file.
set -uo pipefail
STATE="$RUNNER_TEMP/nv-signing"
KC="$RUNNER_TEMP/nv-sign-${GITHUB_RUN_ID:-0}-${GITHUB_RUN_ATTEMPT:-0}-${GITHUB_JOB:-job}.keychain-db"
case "${1:-}" in
  setup)
    set -e
    mkdir -p "$STATE"
    security default-keychain -d user | tr -d ' "' > "$STATE/default"
    security list-keychains -d user | tr -d ' "' | grep -v '/nv-sign-' > "$STATE/list" || true
    pw="$(uuidgen)"
    security delete-keychain "$KC" 2>/dev/null || true
    security create-keychain -p "$pw" "$KC"
    security set-keychain-settings -lut 21600 "$KC"
    security unlock-keychain -p "$pw" "$KC"
    # shellcheck disable=SC2046
    security list-keychains -d user -s "$KC" $(cat "$STATE/list")
    security default-keychain -d user -s "$KC"
    echo "$KC" > "$STATE/keychain"
    echo "NV_KEYCHAIN=$KC" >> "$GITHUB_ENV"
    if [ -n "${APPLE_DEV_CERTIFICATE:-}" ]; then
      umask 077
      printf '%s' "$APPLE_DEV_CERTIFICATE" | base64 --decode > "$STATE/devcert.p12"
      security import "$STATE/devcert.p12" -k "$KC" -P "${APPLE_DEV_CERTIFICATE_PASSWORD:-}" -T /usr/bin/codesign -T /usr/bin/security >/dev/null
      rm -f "$STATE/devcert.p12"
      security set-key-partition-list -S apple-tool:,apple: -s -k "$pw" "$KC" >/dev/null
      id="$(security find-identity -v -p codesigning "$KC" | grep -E '"(Apple Development|Mac Development|iPhone Developer): ' | head -1 | sed -E 's/.*"(.*)"/\1/')"
      if [ -n "$id" ]; then
        serial="$(security find-certificate -c "$id" -p "$KC" | openssl x509 -noout -serial | sed 's/^serial=//')"
        [ -n "$serial" ] && echo "DEV_CERT_SERIAL=$serial" >> "$GITHUB_ENV"
        echo "::notice::Using the imported development certificate ($id)."
      else
        echo "::warning::No valid development identity in APPLE_DEV_CERTIFICATE; Xcode may create one (in the temporary keychain)."
      fi
    fi
    if [ -n "${ASC_KEY_P8:-}" ] && [ -n "${ASC_KEY_ID:-}" ]; then
      mkdir -p "$RUNNER_TEMP/nv-asc"; chmod 700 "$RUNNER_TEMP/nv-asc"
      key="$RUNNER_TEMP/nv-asc/AuthKey_$ASC_KEY_ID.p8"
      ( umask 077; printf '%s' "$ASC_KEY_P8" > "$key" )
      echo "ASC_KEY_PATH=$key" >> "$GITHUB_ENV"
      # altool looks for AuthKey_<id>.p8 here first: never in the user's own ~/.appstoreconnect/private_keys (Devon's key lives there).
      echo "API_PRIVATE_KEYS_DIR=$RUNNER_TEMP/nv-asc" >> "$GITHUB_ENV"
    fi
    echo "Temporary signing keychain ready."
    ;;
  cleanup)
    [ -f "$STATE/keychain" ] && KC="$(cat "$STATE/keychain")"
    security delete-keychain "$KC" 2>/dev/null || true
    if [ -s "$STATE/default" ] && [ -e "$(cat "$STATE/default")" ]; then
      security default-keychain -d user -s "$(cat "$STATE/default")" || true
    else
      security default-keychain -d user -s "$HOME/Library/Keychains/login.keychain-db" || true
    fi
    if [ -s "$STATE/list" ]; then
      # shellcheck disable=SC2046
      security list-keychains -d user -s $(cat "$STATE/list") || true
    fi
    # Any stray per-job keychain of an earlier run that was killed before its cleanup.
    for k in $(security list-keychains -d user | tr -d ' "' | grep '/nv-sign-' || true); do security delete-keychain "$k" 2>/dev/null || true; done
    rm -rf "$RUNNER_TEMP/nv-asc" "$STATE"
    echo "Signing keychain and App Store Connect key removed; default keychain: $(security default-keychain -d user | tr -d ' "')"
    ;;
  *) echo "usage: $0 setup|cleanup" >&2; exit 2 ;;
esac
