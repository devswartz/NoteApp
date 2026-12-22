# Shared task-view cases

`task-views.json` says what Today, Upcoming, My tasks and saved views show. The web, the server and the Apple, Windows
and Android apps each have their own copy of these rules; all of them run this one file.

**The web decides.** Every `expect` was written by running the web's code, never by hand.

- A case is a clock (`now`, `zone`), a saved view's stored query (`view`) and tasks. Tasks list only what differs from
  `taskDefaults`; a task without a title is called by its id. People, workspaces, pages, teams and tags are in `world`.
- `groups[].key`: `overdue`, a date, a priority, a person's name, a team's label, a page's title, `workspace / page`,
  `none` (no date, nobody, no team, no page) or `all` (not grouped). Two groups may have the same key: people who share a
  name (in the order of their ids) and pages of the same title (in the order of their first tasks).
- `mine`: my open tasks. `counts`: the panel's counts, then Today's numbers (left, done today, streak).
- `differs`: a platform known to answer differently, and why. Its runner fails once the difference is gone, so the note
  can't go stale.
- `undecided`: the web's answer looks unintended. Only the web and the server run it until somebody decides.

## Changing a rule

1. Change the web, then run `UPDATE_TASK_CASES=1 node --import tsx --test tests/taskViewContract.test.ts` and read the
   diff: it is the list of what users will see change. New cases go in the same way (leave `expect` as in another case).
2. Copy the file to `tests/contracts/` on `rewrite/native`. `scripts/check-task-cases.mjs` there fails while the copies
   differ. Then fix the apps.
