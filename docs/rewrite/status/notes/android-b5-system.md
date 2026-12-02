# android-b5-system (2026-12-02)

Branch `rewrite/android-b5-system`, cut from `rewrite/native` e1164532. App-only (no core change, no new Gradle dependency). Nothing run on a device or an emulator by hand; CI only.

## Built

- **Tasks offline read-only (173) / Tree and tasks cached for offline reading (228)** (4b78937b): `Backend.cachedTasks` (core `cachedTasks`); `AppViewModel.switchTo` shows the stored tasks at once, before the server's list, and keeps them when the server can't be reached (offline cold start). Edits offline go through the core, which queues task changes (`unsentTaskChanges`), so the list is in fact editable offline. Test `OfflineTasksTest`.
- **Reminders at a fixed time / local notifications (179 local part, 181)** (30f3e546): `system/ReminderPlan.kt` (pure), `ReminderAlarms.kt`, `ReminderReceiver.kt`, `Channels.kt`, `SystemSync.kt`. When the task list changes (3 s debounce), the app reads your reminders of your open, dated tasks (up to 60, core `taskReminders`, `nextFireAt`, as Windows' ReminderToasts) and hands the next 20 to AlarmManager (exact when "Alarms & reminders" is allowed, else `setAndAllowWhileIdle`). The notification ("Task reminders" channel) shows the title (withheld on locked pages and with the app lock on) and "Due Today 14:00", opens the task (`notivelo://w/<ws>/tasks/today?task=<id>`), and has Snooze 10 min / 1 hour / Tomorrow (09:00), local only (a local reminder has no server snooze token). The plan is kept in preferences and rescheduled after a restart or an app update; offline the plan is kept minus tasks done meanwhile; sign-out clears alarms and notifications. POST_NOTIFICATIONS asked once (Android 13+), the first time there is a reminder or a task due today. Test `ReminderPlanTest`.
- **Home-screen Today widget (252)** (1353a96d): `system/TodayFeed.kt` (pure), `TodayWidget.kt` (RemoteViews AppWidgetProvider, no Glance), `res/layout/today_widget.xml`, `res/xml/today_widget_info.xml`, `res/values(-night)/widget.xml`. My open tasks due today or overdue (the Today list): count, five rows (Overdue or the time), All clear, Locked (count only with the app lock on), "Open the app to sign in". The app writes the snapshot whenever the task list changes; tap opens Today, a row opens its task; a snapshot from an earlier day shows every row as Overdue. Test `TodayFeedTest`.
- **App icon badge: due today (182)** (510376e9): `system/Badge.kt`. Stock Android has no badge call: a quiet notification in a "Due today" channel (IMPORTANCE_MIN, silent, no status-bar icon, `setNumber`) carries the count while it is above zero; launchers show a dot or the count. Removed at zero and on sign-out. Test `BadgeTextTest`.
- **Share target: Add as task, Save as note (251)** (b2cd50ae): `system/ShareIntake.kt` (pure ShareContent, as Apple's), `ui/system/ShareHost.kt`, ACTION_SEND text/plain filter on MainActivity. The share waits until signed in with a tree and not app-locked, then a menu (phone sheet / tablet card): Add as task opens quick add filled in; Save as note creates a page in the Inbox section (else the first section) titled from the share and writes the text and link as one wide box (`insertTemplateContent`, kind document, once the page's live handle is open), then opens it. Viewers see the choices disabled. Test `ShareContentTest`.
- Look shots (`look/SystemShots.kt`, `[checks]` only): share chooser phone / tablet / viewer / dark, Today widget with rows / all clear / locked / signed out. Not reference states (the web has neither).

Shared files touched (additive only): `Backend.kt` (+`cachedTasks`), `AppViewModel.kt` (cached tasks in `switchTo`, `saveSharedNote`), `AppState.kt` (`ShellActions.saveSharedNote`), `Root.kt` (one `ShareHost` line), `MainActivity.kt` (SystemSync start, share intake).

## Not done

- Fixed-time reminders in the task detail's picker (the "no fixed-time reminders" of line 158): task detail UI, not in this branch's scope.
- Push reminders with snooze (180, FCM), app links (168): need Firebase / Play signing identity.
- Fingerprint unlock (218/220), haptics (253), keyboard-aware layout (254): need a device; haptics would also touch the tasks UI another worker owns.
- Reminders are planned for the open workspace only, and only while the app has run since the task list last changed (no background sync / WorkManager). Reminders on tasks assigned to someone else are not read. The task detail's reminder edits are picked up on the next task list change, not at once.
- No emulator UI test for the share chooser (the offline test source skips SystemSync and share intake).

## Risks

- Nothing seen on a device: alarm timing under Doze, exact-alarm permission (denied by default on Android 14 for new installs: alarms can then come a few minutes late), boot rescheduling, launcher badge rendering (Pixel shows a dot; Samsung/others may show the count), the widget on real launchers, share from Chrome and other apps.
- The badge is a visible (minimised) notification in the shade; Devon may prefer a dot only from reminders. Turning the "Due today" channel off removes it.
- Save as note waits up to 20 s for the page's live handle; offline it fails with a notice (core has no offline page creation through `createPage` + open).

## Pulled

Nothing.

## CI

- Build + JVM tests: 46808479400 (to 30f3e546) green, 46809930423 (to b2cd50ae) green.
- Full `[checks]` run 46810824161 on 5264d610: green (build, JVM tests, look shots, emulator UI tests). The emulator job first failed resolving the Paparazzi Gradle plugin (a network failure before any test ran) and passed on a re-run of that job.
- The new look shots (`SystemShots`) are rendered but not uploaded: `collect-shots.py` only collects the three reference viewports, so they were not looked at.

## PARITY rows to tick (Android column)

- Tasks offline: read-only (line 173)
- Tree and tasks cached for offline reading (line 228)
- Reminders: fixed time or N minutes before (line 179): half (local alarms of reminders set elsewhere; setting reminders was already in the task detail)
- Local notifications (line 181)
- App icon badge: due today (line 182)
- Share sheet / share target (line 251)
- Home-screen Today widget (line 252)
