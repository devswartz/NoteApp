# Open-source licences

Policy for third-party code that ships in Notivelo (the web app, the server image, the native apps and the Rust core).
CI enforces it; Settings → About → Third-party notices shows the result to users.

## The policy

| | Licences |
|---|---|
| **Allowed**, shipped unmodified | MIT, MIT-0, BSD-2-Clause, BSD-3-Clause, ISC, Apache-2.0, MPL-2.0, 0BSD, Unlicense, CC0-1.0, Zlib, OFL-1.1 (fonts, shipped unmodified) |
| **Banned** in shipped code | GPL (any version), AGPL, LGPL-3.0, and source-available licences: BUSL (Business Source), SSPL, Elastic, Commons Clause, PolyForm, Confluent Community, CC non-commercial / no-derivatives |
| Anything else | fails the check until it is reviewed and recorded as a **named exception** |

- A dual licence passes when one of its choices is allowed (`MIT OR GPL-3.0` → we use MIT). `A AND B` needs both.
- `Apache-2.0 WITH LLVM-exception` counts as Apache-2.0 (an exception only grants more).
- MPL-2.0 and the EPL-2.0 exception below are weak copyleft: **use them unmodified only**. If we ever change their
  source files, those files must be published under the same licence.
- Dev-only and build-only packages (test tools, compilers, proc-macros) are not "shipped"; the npm check skips
  dev-dependencies and the Rust notices skip build/dev/proc-macro crates. cargo-deny still checks the whole graph.

### Named exceptions

Each names one package and the licence it declares today; if the package changes licence, the check fails again.
They live in `scripts/licence-policy.json` (npm, NuGet, Gradle, SwiftPM) and `deny.toml` (Rust).

| Package | Licence | Where | Status |
|---|---|---|---|
| elkjs | EPL-2.0 | Flow auto-layout (web, server) | Approved (Devon, 2026-12-08). EPL-2.0 is treated like MPL-2.0: weak copyleft, unmodified use only, notice shown. Fallback if it must go: @dagrejs/dagre (MIT). |
| dejavu-fonts-ttf | Bitstream Vera font licence + public domain | Flow snapshot PNGs (server) | Approved (Devon, 2026-12-08): unmodified, notice shown. |
| Noto fonts (Noto Sans, Symbols, Math, Sans JP, Emoji) | OFL-1.1 | PDF export (web), `public/fonts/pdf/` | **Approved by Devon (2026-12-16).** Not an npm dependency (copied by `scripts/pdf-fonts.mjs`), so `npm run licences` doesn't see it; shipped unmodified (woff slices) with `LICENSE.txt` beside them. OFL allows embedding in documents. @pdf-lib/fontkit (MIT) is the only new package. |
| unicode-ident (crate) | (MIT OR Apache-2.0) AND Unicode-3.0 | build-time only (proc-macros) | Approved (Devon, 2026-12-09): permissive data licence, shipped unmodified, notice shown. |
| webpki-root-certs (crate) | CDLA-Permissive-2.0 | Rust core TLS roots (Android, Linux) | Approved (Devon, 2026-12-09): permissive data licence, shipped unmodified, notice shown. |
| Microsoft.WindowsAppSDK, Microsoft.Web.WebView2, Microsoft.Graphics.Win2D (NuGet) | Microsoft licence terms | Windows app | Approved (Devon, 2026-12-09): Microsoft's own platform SDK licences, required for the Windows app, unmodified, notice shown. Win2D could move to Vortice.Direct2D1 (MIT). |
| Microsoft.Windows.SDK.BuildTools (NuGet) | Windows SDK licence | Windows build only | Build tool, not shipped. |

A package that declares no licence at all (some Maven POMs) can get its real licence from `overrides` in
`scripts/licence-policy.json`, with the reason: today only org.rustls:rustls-platform-verifier (MIT OR Apache-2.0, the
Android half of the crate of the same name).

To add an exception: get Devon's OK, add the entry (with `declared` = the licence string the package declares) and a row here.

## The checks

| What | Where | Command |
|---|---|---|
| npm (web app, server, Capacitor/Tauri shells) | `ci.yml` → check | `npm run licences` (`scripts/licences.mjs check`) |
| Rust core (`crates/`) | `licences.yml` → cargo-deny | `cargo deny check licenses` (`deny.toml`) |
| SwiftPM (Apple app) | Apple build jobs | `node scripts/notices.mjs --rust --swiftpm apps/apple/project.yml --out …` |
| NuGet (Windows app) | Windows build jobs, after restore | `node scripts/notices.mjs --rust --nuget apps/windows/Notivelo.Windows/obj/project.assets.json --out …` |
| Gradle (Android app) | Android build jobs | `./gradlew :app:listRuntimeDependencies`, then `node scripts/notices.mjs --rust --gradle app/build/notices/runtime-deps.tsv --out …` |

`node scripts/licences.mjs report` lists every shipped npm package with its licence.

## Third-party notices

Generated at build time from the dependency trees and bundled with each app; nothing generated is committed.

- Web: `npm run build` runs `scripts/licences.mjs notices` → `public/third-party-notices.json` → Settings → About →
  Third-party notices (`src/components/ThirdPartyNotices.tsx`), loaded only when opened.
- Native: `scripts/notices.mjs` writes `third-party-notices.json` into each app's resources (Apple `Resources/`,
  Windows `Assets/`, Android `assets/`): the Rust core's crates plus the platform's own packages. Each app shows it
  under Settings → About → Third-party notices.
- Format: `{ format: 1, packages: [{ name, version, licence, author?, url?, text?, source? }], texts: [string] }`;
  `text` indexes `texts` (identical licence texts are stored once). Packages without a licence file get the standard
  text from `scripts/licence-texts/<SPDX>.txt` where we have one.
