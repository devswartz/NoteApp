#!/usr/bin/env bash
# Manual App Store signing with STORED certificates and profiles (docs/APPLE-SIGNING-CI.md on rewrite/native). Nothing here talks to Apple's
# provisioning service: no -allowProvisioningUpdates, so no run can create a certificate or a profile. Used by apple-native.yml
# (rewrite/native) and apple-release.yml (main).
#
#   apple-manual-signing.sh keychain
#       env DIST_P12 / DIST_P12_PASSWORD (base64 .p12 of the team's "Apple Distribution" certificate, today the secret
#       APPLE_MAS_APP_CERTIFICATE) and optionally INSTALLER_P12 / INSTALLER_P12_PASSWORD ("3rd Party Mac Developer Installer",
#       APPLE_MAS_INSTALLER_CERTIFICATE). Imports them into a temporary keychain and puts SIGN_KEYCHAIN in $GITHUB_ENV.
#   apple-manual-signing.sh profile <ENV_VAR>
#       Installs the base64 provisioning profile in $ENV_VAR and prints "<bundle id>=<profile UUID>" (read from the profile).
#   apple-manual-signing.sh options <out.plist> <export|upload> <internal: true|false> [--installer] <bundle id>=<UUID>...
#       Writes app-store-connect export options with signingStyle manual.
#   apple-manual-signing.sh adhoc <archive.xcarchive> <app entitlements> [<appex name>=<entitlements>...]
#       Signs an UNSIGNED archive's app ad hoc with its entitlements (extensions first), so the export keeps them.
#   apple-manual-signing.sh cleanup
set -euo pipefail

cmd="${1:-}"; shift || true

case "$cmd" in
  keychain)
    : "${DIST_P12:?DIST_P12 (the Apple Distribution .p12, base64) is not set}"
    KEYCHAIN="$RUNNER_TEMP/signing.keychain-db"
    KEYCHAIN_PASSWORD="$(uuidgen)"
    security delete-keychain "$KEYCHAIN" 2>/dev/null || true
    security create-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
    security set-keychain-settings -lut 21600 "$KEYCHAIN"
    security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
    import() { # <base64> <password>
      local f; f="$(mktemp "$RUNNER_TEMP/p12.XXXXXX").p12" # security import infers the format from the extension
      printf '%s' "$1" | base64 --decode > "$f"
      security import "$f" -f pkcs12 -k "$KEYCHAIN" -P "$2" -T /usr/bin/codesign -T /usr/bin/productbuild -T /usr/bin/security >/dev/null
      rm -f "$f" "${f%.p12}"
    }
    import "$DIST_P12" "${DIST_P12_PASSWORD:-}"
    [ -n "${INSTALLER_P12:-}" ] && import "$INSTALLER_P12" "${INSTALLER_P12_PASSWORD:-}"
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null
    security list-keychains -d user -s "$KEYCHAIN" $(security list-keychains -d user | tr -d '"')
    echo "SIGN_KEYCHAIN=$KEYCHAIN" >> "$GITHUB_ENV"
    # The chain only validates with Apple's intermediate in a keychain of the search list; self-hosted Macs may lack it.
    intermediates="$(dirname "$0")/apple-intermediates.sh"
    if [ -f "$intermediates" ]; then bash "$intermediates" "$KEYCHAIN" AppleWWDRCAG3; fi
    # Subjects and serials only (public); a missing identity stops here rather than in the export.
    security find-identity -v -p codesigning "$KEYCHAIN" | grep -q '"Apple Distribution: ' \
      || { security find-identity -p codesigning "$KEYCHAIN" || true # with the reason, e.g. CSSMERR_TP_NOT_TRUSTED
           echo "::error::no valid Apple Distribution identity in the imported .p12 (expired or revoked?)"; exit 1; }
    for cn in "Apple Distribution" "3rd Party Mac Developer Installer"; do
      security find-certificate -a -c "$cn" -p "$KEYCHAIN" 2>/dev/null | openssl x509 -noout -subject -serial -enddate 2>/dev/null \
        | sed 's/^/  /' || true
    done
    if [ -n "${INSTALLER_P12:-}" ] && ! security find-certificate -c "3rd Party Mac Developer Installer" "$KEYCHAIN" >/dev/null 2>&1 \
       && ! security find-certificate -c "Mac Installer Distribution" "$KEYCHAIN" >/dev/null 2>&1; then
      echo "::error::no Mac installer certificate in INSTALLER_P12"; exit 1
    fi
    echo "::notice::Manual signing: imported the stored Apple Distribution certificate${INSTALLER_P12:+ and the Mac installer certificate}; no certificate is created."
    ;;

  profile)
    var="${1:?usage: profile <ENV_VAR>}"
    b64="${!var:-}"
    [ -n "$b64" ] || { echo "::error::$var is not set" >&2; exit 1; }
    f="$(mktemp "$RUNNER_TEMP/profile.XXXXXX")"
    printf '%s' "$b64" | base64 --decode > "$f"
    plist="$f.plist"
    security cms -D -i "$f" > "$plist"
    get() { /usr/libexec/PlistBuddy -c "Print :$1" "$plist" 2>/dev/null; }
    uuid="$(get UUID)"
    appid="$(get Entitlements:application-identifier || get Entitlements:com.apple.application-identifier)"
    team="$(get TeamIdentifier:0)"
    bundle="${appid#"$team".}"
    [ -n "$uuid" ] && [ -n "$bundle" ] || { echo "::error::$var is not a provisioning profile" >&2; exit 1; }
    ext=mobileprovision; [ "$(get Platform:0)" = OSX ] && ext=provisionprofile
    for dir in "$HOME/Library/MobileDevice/Provisioning Profiles" "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"; do
      mkdir -p "$dir" && cp "$f" "$dir/$uuid.$ext"
      echo "$dir/$uuid.$ext" >> "$RUNNER_TEMP/installed-profiles"
    done
    echo "$var: '$(get Name)' $bundle, expires $(get ExpirationDate)" >&2
    rm -f "$f" "$plist"
    echo "$bundle=$uuid"
    ;;

  options)
    out="$1" dest="$2" internal="$3"; shift 3
    installer=""
    if [ "${1:-}" = --installer ]; then installer='<key>installerSigningCertificate</key><string>3rd Party Mac Developer Installer</string>'; shift; fi
    profiles=""
    for pair in "$@"; do profiles+="<key>${pair%%=*}</key><string>${pair#*=}</string>"; done
    cat > "$out" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$dest</string>
  <key>teamID</key><string>${APPLE_TEAM_ID:?}</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  $installer
  <key>provisioningProfiles</key><dict>$profiles</dict>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><$internal/>
</dict></plist>
PLIST
    ;;

  adhoc)
    archive="$1" app_ent="$2"; shift 2
    app="$(find "$archive/Products/Applications" -maxdepth 1 -name '*.app' | head -1)"
    [ -n "$app" ] || { echo "::error::$archive has no app"; exit 1; }
    # Everything nested first (the proven Mac pattern), then each extension and the app itself with their entitlements.
    codesign --force --deep --sign - "$app"
    for pair in "$@"; do
      appex="$(find "$app" -maxdepth 3 -path "*/PlugIns/${pair%%=*}.appex" | head -1)"
      [ -n "$appex" ] || { echo "::error::no ${pair%%=*}.appex in $app"; exit 1; }
      codesign --force --sign - --entitlements "${pair#*=}" "$appex"
    done
    if [ -d "$app/Contents" ]; then
      codesign --force --sign - --options runtime --entitlements "$app_ent" "$app"
    else
      codesign --force --sign - --entitlements "$app_ent" "$app"
    fi
    { codesign -d --entitlements - --xml "$app" 2>/dev/null | grep -oE '<key>[^<]+</key>' | sed -E 's/<\/?key>//g' | tr '\n' ' '; } || true; echo
    ;;

  cleanup)
    [ -n "${SIGN_KEYCHAIN:-}" ] && security delete-keychain "$SIGN_KEYCHAIN" 2>/dev/null || true
    # Only what this run installed (a self-hosted Mac keeps its own profiles).
    if [ -f "$RUNNER_TEMP/installed-profiles" ]; then
      while IFS= read -r installed; do rm -f "$installed"; done < "$RUNNER_TEMP/installed-profiles"
      rm -f "$RUNNER_TEMP/installed-profiles"
    fi
    ;;

  *)
    sed -n '2,20p' "$0"; exit 2 ;;
esac
