# android-b3-calendar: Calendar and Tasks (branch `rewrite/android-b3-calendar`)

Worker notes for the manager: what was built, what is not, risks, CI, and the PARITY rows to tick. Nothing here has run on a device or an emulator (no local JDK or built core on this PC); CI is the only check.

## Built

1. **Calendar** (`ui/calendar/`, `data/CalendarModel.kt`): the web's `CalendarView` on the phone Calendar tab and the tablet rail. Month (six weeks from Monday, out-of-month days grey, today's pill, up to 4 chips a day then "+N more") and Week (tablet: tall columns with the date beside the weekday; phone: an agenda, one row per day). Chips as `.cal-task` (priority bar, overdue red, done struck, time first). "No date" tray beside the grid (tablet, 220 wide) or under it (phone). Touch rules as the web: in Month a tap on a day opens its week; in Week a tap on a day or its + opens quick add on that day, a tap on a chip opens the task. **Reschedule**: long-press a chip and drag it onto another day or onto "No date" (the target highlights; `updateTask` with the new date, keeping the time, or clearing date and time). Status (Open / Completed / All). Tablet: Calendar ribbon (New task | Today, Previous, Next | Week, Month | Mine, Everyone, Tags, Team) and the Calendar panel (mini month with dots, follows the big calendar). Phone: Today, arrows and Month / Week in the header; the drawer on the Calendar tab shows the mini month and Filters (Assigned to me / Everyone, Tags, Team). Mine = assigned to me or my unassigned to-dos (web `isMine`); a team includes its subteams. Look states `tasks-calendar` (reference in all three viewports) and `calendar-week` (no reference). Tests: `CalendarTest` (grid, steps, mine, status, sorting, tag and team filters, drops), `CalendarModelTest` (tab, state kept, drop reschedules).

## Not done

## Risks

## Pulled

## CI

## PARITY rows to tick (Android column)
