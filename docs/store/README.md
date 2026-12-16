# Store screenshots

The store screenshots show the **native** apps (since the first native store release). They are made in CI only, by
`.github/workflows/store-screenshots.yml`: the real apps, signed in to the real server running on the CI runner itself with
made-up demo content (`scripts/store-assets/native/seed.ts`: the staging demo seed plus `scripts/store-assets/seed-extra.ts`,
"Studio Team", the "Café Website" notebook, Alex Rivera, Jordan Lee, Priya Shah). Light theme, clean status bar (9:41, full
battery), exact store pixel sizes. No real account, no personal data, no secrets.

```sh
gh workflow run store-screenshots.yml --ref rewrite/native -f platforms=both   # or apple / windows
gh run download <run-id> -n store-screenshots-apple   -D shots/apple
gh run download <run-id> -n store-screenshots-windows -D shots/windows
```

The artifacts hold every candidate screen (`page-kickoff`, `page-brief`, `page-structure`, `page-checklist`, `tasks-today`,
`tasks-upcoming`, `tasks-my`, `calendar`, `notes`, `drawer`, `share`) per device (`-f only=mac,ipad-13` limits the Apple job); the store sets in the
folders below are picked from them.

## Where they go (nothing uploads them automatically)

| Store | Slot | Size (px) | Repo folder | Uploaded |
|---|---|---|---|---|
| App Store, iPhone | 6.9" display | 1320 x 2868 | `docs/store/ios-6.9/` | by hand: App Store Connect > the app > the version > iOS > Previews and Screenshots > iPhone 6.9" |
| App Store, iPhone | 6.3" display (optional: Apple scales the 6.9" ones down if absent) | 1206 x 2622 | `docs/store/ios-6.3/` | same page, iPhone 6.3" |
| App Store, iPad | 13" display, landscape | 2752 x 2064 | `docs/store/ipad-13/` | same page, iPad 13" |
| Mac App Store | Mac (16:10) | 2880 x 1800 | `docs/store/mac/` | App Store Connect > the app > the version > macOS > Previews and Screenshots |
| Microsoft Store | Desktop screenshots (4 to 10, 1366 x 768 or larger) | 1600 x 900 (window frame; one cropped to 1600 x 768) | `docs/store/windows/` | by hand: Partner Center > Notivelo > the submission > Store listings > English > Screenshots |

Up to 10 per slot; order them as numbered (`01-…` first). The store release (`scripts/release.sh --store`,
`scripts/store-submit.mjs`) never touches screenshots: a new App Store version copies them from the live one, and the
Microsoft Store submission keeps the draft's listing. So **new screenshots must be uploaded before the store release is
submitted**, and the repo folders are the record of what is live.

The Capacitor/Tauri-era composed slides (caption + device frame, `scripts/store-assets/capture.cjs` / `compose.cjs`) are
replaced; `compose.cjs` can still wrap raw native shots in captions if marketing slides are wanted later.
