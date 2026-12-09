# Parity sweep: web changes since v1.5.25 on Windows and Android

Started 2026-12-08 (worker a1a99b22). The checklist comes from the web `CHANGELOG.md` on `origin/main`
(v1.5.26 to v1.5.55) and the design docs in `docs/design/` on `main`. Apple is swept separately.

Key: **done** = built and green in CI (nothing here is run on a device or a real server unless it
says so) · **partial** = built in part, the gap is named · **missing** = not built yet · **skip** =
out of this sweep (owner named) · **n/a** = server or web only.

Branches: `rewrite/parity-windows`, `rewrite/parity-android`, shared core `rewrite/core-workspace-extras`.

## Checklist

| # | Web change (version) | Windows | Android |
|---|---|---|---|
| 1 | Tasks page phases A–D: filter bar, ribbon, saved views from any view, Completed toggle, Team in All tasks, compact rows, selection boxes, keys (v1.5.30, v1.5.31, v1.5.34) | see §1 | see §1 |
| 2 | Today / Upcoming / My Tasks each show their own tasks (v1.5.45) | see §1 | see §1 |
| 3 | Workspace icons + notebook binder glyph (v1.5.40, `workspace-icons.md`) | see §2 | see §2 |
| 4 | Request access (v1.5.40, `request-access.md`) | see §2 | see §2 |
| 5 | Workspace order kept with the account (v1.5.36, v1.5.40) | see §2 | see §2 |
| 6 | PDF printouts: show, chip, ink on them (v1.5.39, `pdf-printout.md`) | see §3 | see §3 |
| 7 | Insert PDF, Import → PDF, Print/Export with printouts, Settings → Printing → Page titles (v1.5.39, v1.5.42) | see §3 | see §3 |
| 8 | Subsection pages under headers (v1.5.27) | n/a: no pages column (pages folded in the tree, as the web's folded layout) | done (phone `SubsectionPages`) |
| 9 | Select tasks mode in notes (v1.5.37) | done | done |
| 10 | Task clipboard in the task list (v1.5.34) | done | done |
| 11 | Checklist items tickable, subtasks vs checklists look (v1.5.34) | done | done |
| 12 | Tab with a menu open picks the item; Tab / Shift+Tab / Backspace at a task's start (v1.5.44) | done | done |
| 13 | Notes ribbon Task menu (v1.5.37) | done | done |
| 14 | Line drag drops where you point (v1.5.28) | done (core `lineDrop*`) | partial: before/after a block only, no indent snap |
| 15 | One link editor for web and page links (v1.5.29) | partial: no page search in the editor | partial: no page search in the editor |
| 16 | Saved views reorder (v1.5.30) | see §1 | see §1 |
| 17 | Deleted tasks go to the Trash; Trash lists tasks (v1.5.26) | partial: deletes go to Trash (task model); the Trash screen lists no tasks | partial: same |
| 18 | Completing a task completes its subtasks (v1.5.32) | done (server) | done (server) |
| 19 | Missed-mention notice / push (v1.5.49) | skip: done earlier | skip: done earlier |
| 20 | Third-party notices, string catalog (v1.5.47) | skip: Phase 0 worker f5b5372d | skip: same |
| 21 | Select-mode polish, task reorder handle, Manage-workspaces link | skip: worker d303420d | skip: same |
| 22 | Server-only changes (v1.5.35, v1.5.38, v1.5.41, v1.5.46, v1.5.48, v1.5.50–55) | n/a | n/a |
