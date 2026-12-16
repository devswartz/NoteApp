#!/usr/bin/env bash
# S3 + S7: Uno Skia compile spike and the Windows-only API audit. Output goes to $OUT (default target/linux-spike-out/uno).
# Needs the core built (bash crates/nv-core/build-linux.sh) and dotnet 9 SDK.
set -uo pipefail
cd "$(dirname "$0")"
ROOT=$(cd ../../../../.. && pwd)
OUT=${OUT:-$ROOT/target/linux-spike-out/uno}
mkdir -p "$OUT"
SRC=$ROOT/apps/windows/Notivelo.Windows

# --- which Uno.Sdk: the newest stable on nuget.org (recorded in the output)
UNO=${UNO_SDK_VERSION:-$(curl -fsS https://api.nuget.org/v3-flatcontainer/uno.sdk/index.json | python3 -c "import sys,json;v=[x for x in json.load(sys.stdin)['versions'] if '-' not in x];print(v[-1])")}
echo "Uno.Sdk $UNO" | tee "$OUT/uno-sdk-version.txt"
printf '{ "msbuild-sdks": { "Uno.Sdk": "%s" }, "sdk": { "rollForward": "latestFeature" } }\n' "$UNO" > global.json

# --- source inventory: all app .cs except obj/bin, the XAML code-behinds (their XAML is not linked) and anything using Win2D
cd "$SRC"
find . -name '*.cs' -not -path './obj/*' -not -path './bin/*' | sort > "$OUT/all-cs.txt"
grep -l 'Microsoft.Graphics.Canvas' $(cat "$OUT/all-cs.txt") | sort > "$OUT/win2d-files.txt"
grep -v -x -f "$OUT/win2d-files.txt" "$OUT/all-cs.txt" | grep -v '\.xaml\.cs$' > "$OUT/linked-cs.txt"
wc -l "$OUT/all-cs.txt" "$OUT/win2d-files.txt" "$OUT/linked-cs.txt" | tee "$OUT/inventory.txt"
cd - >/dev/null
{
  echo '<Project><ItemGroup>'
  while read -r f; do
    f=${f#./}; echo "<Compile Include=\"$SRC/$f\" Link=\"App/$f\" />"
  done < "$OUT/linked-cs.txt"
  echo '</ItemGroup></Project>'
} > linked-sources.props

# --- S7: Windows-only platform APIs named in the app's sources (file counts per API family)
{
  for p in 'Microsoft.Graphics.Canvas' 'WebView2' 'Windows.Graphics.Imaging' 'BitmapDecoder' 'Windows.Graphics.Printing' 'PrintManager' 'Windows.Data.Pdf' \
           'Windows.Storage' 'Windows.ApplicationModel' 'Windows.UI.Input.Inking' 'Windows.Security.Credentials' 'PasswordVault' 'DataProtection|ProtectedData' \
           'Windows.UI.Notifications' 'Microsoft.Windows.AppNotifications' 'Windows.Networking.PushNotifications' 'DllImport|LibraryImport' 'user32|shell32|kernel32' \
           'Windows.System' 'Windows.Media.SpeechRecognition' 'Microsoft.UI.Input' 'Windows.UI.Text.Core|CoreTextEditContext' 'Windows.Win32|Microsoft.Windows.Sdk' \
           'Microsoft.Windows.Storage' 'Windows.Devices|Windows.Media.Capture' 'RegistryKey|Microsoft.Win32' 'Windows.UI.StartScreen' 'AppWindow|OverlappedPresenter'; do
    n=$(cd "$SRC" && grep -rlE "$p" --include='*.cs' --exclude-dir=obj --exclude-dir=bin . | wc -l)
    echo "$n files  $p"
  done
} | sort -rn | tee "$OUT/api-audit.txt"
(cd "$SRC" && grep -rnE 'Microsoft.Win32|DllImport|LibraryImport|PasswordVault|ProtectedData' --include='*.cs' --exclude-dir=obj --exclude-dir=bin . | cut -c1-200) > "$OUT/api-audit-lines.txt" || true

# --- S3: restore + build, errors kept; then bucket by error code and by missing type or namespace
dotnet restore UnoCompile.csproj 2>&1 | tail -30 | tee "$OUT/restore.log"
dotnet build UnoCompile.csproj -c Debug --no-restore -v:q -clp:NoSummary -p:ContinuousIntegrationBuild=true -maxcpucount:2 2>&1 | tee "$OUT/build.log" | tail -5
grep -E ': error [A-Z]+[0-9]+' "$OUT/build.log" | sed -E 's/\[[^]]*\]$//' | sort -u > "$OUT/errors.txt"
echo "unique errors: $(wc -l < "$OUT/errors.txt")" | tee "$OUT/buckets.txt"
{
  echo "== by error code"; grep -oE 'error [A-Z]+[0-9]+' "$OUT/errors.txt" | sort | uniq -c | sort -rn | head -30
  echo "== missing types/namespaces (CS0246/CS0234)"; grep -E 'CS0246|CS0234' "$OUT/errors.txt" | grep -oE "'[^']+'" | sort | uniq -c | sort -rn | head -80
  echo "== missing members (CS1061/CS0117/CS0103)"; grep -E 'CS1061|CS0117|CS0103' "$OUT/errors.txt" | grep -oE "(does not contain a definition for|does not exist in the current context)|'[^']+'" | paste -sd' ' | head -c 0; grep -E 'CS1061|CS0117|CS0103' "$OUT/errors.txt" | sed -E 's/^[^:]*: error //' | sort | uniq -c | sort -rn | head -80
} >> "$OUT/buckets.txt"
cat "$OUT/buckets.txt"
exit 0
