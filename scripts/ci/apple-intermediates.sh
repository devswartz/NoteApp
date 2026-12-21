#!/usr/bin/env bash
# Import Apple's intermediate CAs into a keychain so Developer ID / Distribution chains validate
# on self-hosted Macs that lack them. Usage: apple-intermediates.sh <keychain> [DeveloperIDG2CA] [AppleWWDRCAG3] ...
# Each download from apple.com/certificateauthority is pinned by SHA-256; a mismatch fails the step.
# Apple's PKI page (https://www.apple.com/certificateauthority/) publishes the files and expiry dates but NOT
# fingerprints; these were computed from the apple.com downloads on 2026-12-15 (HTTPS) and match the widely
# published values. Re-pin deliberately if Apple rotates a CA.
set -euo pipefail
KEYCHAIN="$1"; shift
pin() {
  case "$1" in
    DeveloperIDG2CA) echo F16CD3C54C7F83CEA4BF1A3E6A0819C8AAA8E4A1528FD144715F350643D2DF3A ;;  # Developer ID Certification Authority (G2), exp 2031-09-17
    AppleWWDRCAG3)   echo DCF21878C77F4198E4B4614F03D696D89C66C66008D4244E1B99161AAC91601F ;;  # Apple WWDR CA (G3), exp 2030-02-20
    *) echo ""; ;;
  esac
}
TMP="${RUNNER_TEMP:-/tmp}"
for ca in "$@"; do
  want="$(pin "$ca")"
  [ -n "$want" ] || { echo "::error::no pinned fingerprint for $ca"; exit 1; }
  curl -fsSL --retry 3 -o "$TMP/$ca.cer" "https://www.apple.com/certificateauthority/$ca.cer"
  got="$(shasum -a 256 "$TMP/$ca.cer" | cut -d' ' -f1 | tr a-f A-F)"
  # fingerprint of the DER file equals the certificate's SHA-256 fingerprint
  if [ "$got" != "$want" ]; then echo "::error::$ca SHA-256 mismatch: got $got, want $want"; exit 1; fi
  # A .p12 can already carry the intermediate; security then fails with "already exists", which is what we want anyway.
  if ! out="$(security import "$TMP/$ca.cer" -k "$KEYCHAIN" -T /usr/bin/codesign 2>&1)"; then
    case "$out" in
      *"already exists"*) echo "$ca already in the keychain ($got)"; continue ;;
      *) echo "$out"; echo "::error::could not import $ca"; exit 1 ;;
    esac
  fi
  echo "imported $ca ($got)"
done
echo "--- Apple roots in System Roots ---"
security find-certificate -a -c "Apple Root CA" /System/Library/Keychains/SystemRootCertificates.keychain | grep -E '"labl"|"alis"' || echo "::warning::no 'Apple Root CA' in SystemRootCertificates.keychain"
