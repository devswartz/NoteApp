# admin-stats (branch `rewrite/admin-stats`, from `rewrite/native`)

Admin stats on every native app. PARITY.md not touched.

## Rows to tick

- **Admin stats (server admins)**, PARITY data row 204 (Apple/Windows numbering; Android status row 133): tick **iPad, iPhone, Mac, Windows, Android**.

## What was built

- **Core** (`crates/nv-core/src/admin_stats.rs`, `crates/nv-api/src/admin.rs`): two new calls, `isServerAdmin()` (GET `/admin/me`; a 403 answers false) and `serverAdminStats()` (GET `/admin/stats`, flattened into the new `AdminStats` record with `AdminStatusCount` rows). New records only; nothing Kotlin constructs changed. Every part of the server's answer has a default, so an older server still reads. The call is `serverAdminStats`, not `adminStats`, so C# doesn't clash with the record name. Tests: `crates/nv-core/tests/admin_stats.rs`.
- **Apps**: Settings asks `isServerAdmin()` when it opens; only a true answer shows an "Admin stats" nav entry (errors keep it hidden). The page shows a Refresh button with a loading / error line and four settings cards: Server (version, uptime, memory, database size), Content (users, workspaces, notebooks, pages, open and done tasks, signed-in devices), Live (open pages, connections, event users and sockets, sync updates and size, saves, slowest apply and save, largest page) and Requests (since, total, health checks, one row per status class, latency p50 / p95 / p99 and samples).
  - Apple: `Sources/Shared/Shell/SettingsAdminStats.swift`, entry in `SettingsScreen.swift` (App group, above About).
  - Windows: `Views/SettingsView.AdminStats.cs`, `Data/CoreNotesSource.ServerAdmin.cs`, `Text/AdminStatsRules.cs` (+ tests); entry after About, checked on each visit to Settings.
  - Android: `ui/settings/AdminStatsSection.kt` (+ `AdminStatsTest`), a "Server" nav group with the entry.

## Caveats

- The web app has no admin screen (only the server routes), so there is no web look to match: the screen follows each app's existing Settings cards and rows. No reference screenshot, no look scene added (sample/fake data answers "not admin", so existing look shots are unchanged).
- Not tried against a real server or on a device; CI build and unit tests only.
