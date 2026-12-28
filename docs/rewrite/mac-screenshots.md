# Screenshots of the real Mac app

How to install the native Mac app (`apps/apple`, scheme `NotiveloMac`) on a Mac (the homelab Intel Mac, macOS 15), open a
page offline and take a screenshot.

**CI never captures the Mac's screen.** Other apps are open on the CI Mac and this repository's artifacts are public, so a
picture of the screen can show something private. In CI the app writes a picture of its own windows instead
(`-NVSnapshot`, below), and `scripts/ci/no-screen-capture.sh` fails the build when a workflow, script or test would read
the screen. `screencapture` in the example below is only for a person at their own Mac, who can see what is on it.

## The artifact

Workflow `apple-native.yml` (job `apple`) uploads **`notivelo-mac-release`** (a zip made with `ditto`, retention 14 days):

- Release build of `NotiveloMac`, **universal** (arm64 + x86_64; the build fails if `lipo -archs` lacks one),
- **ad-hoc signed** (`Signature=adhoc`, no team, no certificate, no entitlements, so no sandbox container),
- built only on request: a manual run of `apple-native.yml` with `mac_release` ticked (`gh workflow run apple-native.yml --ref <branch> -f mac_release=true`), or when the head commit message has `[macrelease]`.

(`notivelo-mac` is the Debug build, also universal now; use the Release one.)

```sh
gh run download <run-id> -n notivelo-mac-release -D /tmp/nv      # contains notivelo-mac-release.zip
ditto -x -k /tmp/nv/notivelo-mac-release.zip /Applications       # -> /Applications/Notivelo.app
xattr -dr com.apple.quarantine /Applications/Notivelo.app        # only if it came through a browser
```

Paths: app `/Applications/Notivelo.app` (display name Notivelo, bundle id `com.devswartz.notivelo`), executable
`/Applications/Notivelo.app/Contents/MacOS/Notivelo`, URL scheme `notivelo` (registered in the app's Info.plist).

## Launch arguments

Passed on the command line as `-Key value` (UserDefaults' argument domain). Each one is honoured only when given, and the app
behaves as usual without them. No Accessibility permission is needed.

| Argument | Effect |
| --- | --- |
| `-NVSampleData YES` | Starts offline, signed in as a demo user, on the bundled sample pages (the corpus mode CI screenshots use, same as `-previewSignedIn YES`). No network, no account, nothing is written to a server. |
| `-NVWindowSize WxH` | Main window **content** size in points, e.g. `1280x800`, placed at the top left of the screen's usable area. Minimum is the app's own 960x600. |
| `-NVOpenURL <url>` | Opens that `notivelo://` link once the app is up (the same path as `open notivelo://…`). In sample mode only sample pages open (see below). |
| `-NVRuleLines lines\|grid\|none` | Forces the page background: ruled lines, grid, or plain. |
| `-NVSnapshot <file.png>` | **Debug builds with sample data only** (`-NVSampleData YES` / `-previewSignedIn YES`, or the store run's loopback demo server). After `-NVSnapshotDelay` seconds (default 14) plus 3, the app draws its main window at 2x into the file, then its own other visible windows over it (a sheet, a dialog, a panel), and quits. Only the app's own windows (`NSApp.windows`): a system window from another process (the Photos picker, an open or save panel, the share sheet) is **not in the picture**. A Release build, or a real signed-in session, refuses at launch (exit status 2); a picture that cannot be written is exit status 3. There is no fallback to the screen. |

`-lookState <state>` and `-theme light|dark` (existing, see `docs/rewrite/LOOK.md`) work too, e.g. `-theme dark`.

## Example

```sh
open -a Notivelo --args -NVWindowSize 1280x800 -NVSampleData YES -NVRuleLines lines -NVOpenURL notivelo://page/corpus:canvas-boxes
sleep 8
screencapture -x /tmp/notivelo-lines.png
```

`open -a … --args` only passes the arguments when the app is **not already running**: quit it first (`osascript -e 'quit app "Notivelo"'`),
or start the binary directly and keep its pid:

```sh
/Applications/Notivelo.app/Contents/MacOS/Notivelo -NVWindowSize 1280x800 -NVSampleData YES -NVRuleLines grid \
  -NVOpenURL notivelo://page/corpus:blocks > /tmp/nv.log 2>&1 &
echo $! > /tmp/nv.pid     # stop it later with: kill "$(cat /tmp/nv.pid)"
```

## Sample pages

Page id (use in `notivelo://page/<id>`), title in the sidebar, and the equivalent workspace form
`notivelo://w/demo-team/p/<id>`:

| Id | Title | URL |
| --- | --- | --- |
| `corpus:canvas-boxes` | Canvas | `notivelo://page/corpus:canvas-boxes` |
| `corpus:sandbox` | Sandbox (a copy of canvas-boxes) | `notivelo://page/corpus:sandbox` |
| `corpus:blocks` | Blocks | `notivelo://page/corpus:blocks` |
| `corpus:lists` | Lists | `notivelo://page/corpus:lists` |
| `corpus:tasks` | Tasks | `notivelo://page/corpus:tasks` |
| `corpus:settings-and-ink` | Settings and ink | `notivelo://page/corpus:settings-and-ink` |
| `corpus:document-page` | Document page | `notivelo://page/corpus:document-page` |
| `corpus:geometry-defaults` | Geometry | `notivelo://page/corpus:geometry-defaults` |
| `corpus:converted` | Converted | `notivelo://page/corpus:converted` |

Without `-NVOpenURL` the app opens `corpus:canvas-boxes` (or the case named by `-page <case>`). Other bundled cases
(`empty`, `bad-settings`, `newer-format`, `sanitize`) open the same way but are test data, not nice pages.

## Links into a running app

`notivelo://page/<id>` and `notivelo://w/<workspace>/p/<page>` open that page in the running app's window (the app's one
window takes the link, `handlesExternalEvents`), so `open "notivelo://page/corpus:lists"` switches the page of an app started
with `-NVSampleData YES`. In sample mode the workspace part is ignored and non-sample ids are ignored. Without sample data
(a signed-in app) the same links go to the real workspace and page as before.
