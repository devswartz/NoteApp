# Shared BDD scenarios: one set of plain-English tests for web, Windows, Mac, iPad and Android

Status, 2026-12-13: the kit, the four drivers and `bdd.yml` are built and run in CI (current results at the end of section 14). The rest of this document is the design the drivers were built from.

Why: Devon asked for "robust BDD testing to avoid more issues like this and catch functionality drops across new releases". The issues were regressions that only showed on one platform: Mac ribbon buttons that did nothing, a task that needed two clicks for the caret, typing after an image, a Tasks badge counting the whole workspace, ink strokes that undid themselves. Each one was fixed on one platform, with nothing to stop it coming back there or showing up on another. The answer is one set of scenarios in plain English, written once and run against every platform, on demand and before every full release. It ships before 2.0.

Contents: [Layout](#1-layout) · [How it works](#2-how-it-works) · [Gherkin conventions](#3-gherkin-conventions) · [Tags](#4-tags) · [Step vocabulary](#5-step-vocabulary) · [Sample data and test hooks](#6-sample-data-and-test-hooks) · [Accessibility identifiers](#7-accessibility-identifiers) · [Platform drivers](#8-platform-drivers) · [Generated code and the runtime](#9-generated-code-and-the-runtime) · [Reporting](#10-reporting) · [Anti-flake rules](#11-anti-flake-rules) · [CI](#12-ci) · [When tests run (trigger policy)](#13-when-tests-run-trigger-policy) · [Scenario status per platform](#14-scenario-status-per-platform) · [Rollout](#15-rollout) · [Adding a scenario for a new regression](#16-adding-a-scenario-for-a-new-regression) · [Open points](#17-open-points-for-devon)

---

## 1. Layout

```
features/                          shared by every platform (source of truth: rewrite/native until the 2.0 merge)
  smoke.feature                    open app, tree, create / type / rename a page
  ribbon.feature                   Notes ribbon buttons (wide layout)
  editor.feature                   typing around images, blank lines
  images.feature                   the space beside an image, moving images (docs/design/images.md)
  tasks.feature                    task caret, tick behaviour, page Tasks badge
  notifications.feature            mark all read, clear read, dismiss
  locked-pages.feature             lock screen, locked page menu
  ink.feature                      strokes persist, no self-undo
  import.feature                   Import PDF… from the page menu
  layout.feature                   sidebar / page list resize and persistence
  vocabulary.json                  the ONLY allowed step phrases (machine-readable; section 5 mirrors it)
  fixtures/
    sample-data.json               the deterministic sample data every platform loads (section 6)
    sample.png                     160x90 image used by the Image scenarios and the Image page
    Quarterly report.pdf           one-page PDF for Import PDF (the page is named after the file)

scripts/bdd/                       to be written (phase 1)
  gen.mjs                          .feature + vocabulary.json -> per-platform test source
  lint.mjs                         every step matches exactly one vocabulary entry; tag rules
  summary.mjs                      JUnit XML from all platforms -> markdown summary
  xcresult-junit.mjs               .xcresult -> JUnit XML (Apple)

Drivers (to be written, phase 2), one per platform:
  tests/bdd/web/                   on main (the web app lives there): steps.ts, world.ts, fixture.ts
  playwright.bdd.config.ts         on main
  apps/windows/Notivelo.Windows.UiTests/Bdd/       BddRuntime.cs, Steps.cs (+ Generated/, gitignored)
  apps/apple/BddTests/                             BddRuntime.swift, Steps.swift (+ Generated/, gitignored)
  apps/android-native/app/src/androidTest/kotlin/com/notivelo/app/bdd/   BddRuntime.kt, Steps.kt
.github/workflows/bdd.yml          reusable: workflow_dispatch + workflow_call (section 12)
```

One `.feature` per product area. A new area gets a new file; a regression in an existing area goes in that area's file. Keep files under about 15 scenarios; split by sub-area (`tasks-badge.feature`) after that.

Branches: until the 2.0 merge, `features/` and `scripts/bdd/` live on `rewrite/native`, where the native apps are. The web app and its driver live on `main`. `bdd.yml` checks out the scenarios from `features_ref` (default: the native commit under test) separately from the app source, so one scenario set drives both branches and nothing is copied by hand. After 2.0 everything is in one tree and `features_ref` defaults to the same commit.

## 2. How it works

```
features/*.feature ──┐
vocabulary.json ─────┼─► scripts/bdd/gen.mjs --platform <p> ──► generated tests, one test per scenario
                     │       (parses with @cucumber/gherkin,         web:     tests/bdd/web/.gen/*.spec.ts   (Playwright Test)
                     │        matches steps with                     windows: Bdd/Generated/*.g.cs           (xunit)
                     │        @cucumber/cucumber-expressions,        apple:   BddTests/Generated/*.swift     (XCTest)
                     │        resolves tags to a status per          android: build/generated/bdd/**/*.kt    (JUnit4)
                     │        platform)
                     └─► each generated test calls the platform's runtime:
                           run(scenario, status, [(stepId, args), ...])  ──►  Steps registry: stepId -> code that drives the app
```

**Decision: one small generator for all four platforms, instead of four Gherkin runners** (playwright-bdd, Reqnroll, a Swift parser, Cucumber-Android):

- **Same rules everywhere.** Tag handling, pending/skip, "undefined step = pending", retry and result naming are written once in `gen.mjs` and a ~150-line runtime per platform. With four BDD frameworks each would differ (Reqnroll's missing-step outcome, playwright-bdd's `missingSteps`, Cucumber-Android's ignored state) and the summary would mean different things per column.
- **Drivers never parse text.** The generator matches each step against `vocabulary.json` at generation time and emits a step **id** plus typed arguments (`("task.click_checkbox", ["Draft release notes"])`). A platform implements a dictionary of ids. Typos in a `.feature` fail `lint.mjs` in seconds, not a 20-minute Apple run.
- **Native test tooling stays native.** Each scenario becomes an ordinary test method, so per-scenario results, `-only-testing`, `--filter`, xcresult, Gradle reports, Playwright traces and the existing harnesses (`AppHost`, `OfflineTestBase`, `helpers.ts`) all keep working. XCTest finds tests through the Objective-C runtime at compile time, so parsing `.feature` files at test time would collapse everything into one test; generating is the only way to get one result per scenario there.
- **Web: the generator, not playwright-bdd.** playwright-bdd would work for the web alone, but it brings its own step-definition style (`Given('...')` regexes in TypeScript), its own missing-step semantics and a second matching engine that can disagree with the vocabulary. The generated `.spec.ts` is plain Playwright Test, so `playwright.bdd.config.ts` gets retries, traces, the JUnit reporter and sharding for free.
- **Windows: the generator, not Reqnroll.** Reqnroll needs its own MSBuild generator and its own `reqnroll.json`, and maps tags to traits by its own rules. The generated xunit class is ~20 lines per scenario in the existing `Notivelo.Windows.UiTests` project, using the existing `AppHost`.

Dependencies (devDependencies in the root `package.json` of both branches): `@cucumber/gherkin`, `@cucumber/messages`, `@cucumber/cucumber-expressions`. Node 22, which every CI job already has (the Apple and Windows jobs install it with `actions/setup-node@v4`).

Generated files are never committed (`.gitignore`: `tests/bdd/web/.gen/`, `apps/windows/Notivelo.Windows.UiTests/Bdd/Generated/`, `apps/apple/BddTests/Generated/`). Each CI job runs `node scripts/bdd/gen.mjs` before building its tests. Locally (on a build machine, never on Devon's working PC) the same command regenerates them.

`gen.mjs` command line:

```
node scripts/bdd/gen.mjs --platform web|windows|mac|ipad|android --out <dir> [--features features] [--tags "@smoke"]
```

`--platform mac` and `--platform ipad` both write Swift. The Swift file carries a status per Apple platform, and the runtime picks one with `#if os(macOS)`. The CI Apple job runs the generator once with `--platform apple`, which is shorthand for both.

## 3. Gherkin conventions

- English, present tense, user's point of view: `When I click the "Bullets" ribbon button`, never `When the BulletsButton is invoked`.
- **Use only phrases from `vocabulary.json`** (section 5). The keyword (Given/When/Then/And/But) does not take part in matching, but use it for meaning: Given = state, When = action, Then = check.
- Quoted parameters use straight double quotes. Names come from the sample data (`"Task page"`, `"Draft release notes"`) or a value list in `vocabulary.json` (`"Bullets"`, `"Import PDF…"` with the real `…` character).
- Every scenario starts from `I am signed in with sample data`, in the scenario or in a `Background:`. That step creates fresh app state. Nothing carries over between scenarios.
- One behaviour per scenario. At most about 12 steps. A Then after every When that changes something.
- No `Scenario Outline` for now (it adds little at this size; the generator will support it later if a feature needs it).
- Description lines under `Scenario:` say why the scenario exists: the regression it guards, with a commit or branch, and the reason for any pending or known-gap tag. `lint.mjs` requires a description on every scenario that has a `@pending-*` or `@known-gap-*` tag.
- Scenario names are unique within a feature and stable: renaming one breaks the flaky/history comparison in the summary. They are sentences: `Ticking a task does not scroll the page`.
- No platform words in steps. Where platforms differ (Cmd vs Ctrl, click vs tap, pixels vs points), the vocabulary says how each driver maps it (`Mod+Z`, "logical pixels").

## 4. Tags

| Tag | Where | Meaning |
|---|---|---|
| `@web` `@windows` `@mac` `@ipad` `@android` | Feature or Scenario | The scenario **applies** on that platform. Gherkin tags inherit, so put the common set on `Feature:` and add the rest per scenario. A scenario with none of them applies to all five. A scenario that doesn't apply to a platform is not generated there and shows as "n/a". |
| `@smoke` | Scenario | In the smoke set: `bdd.yml` with `suite: smoke` runs only these. All seed scenarios but one are smoke. |
| `@pending-<platform>` | Scenario | Applies there, but **not automatable yet** or **not implemented in the driver yet**: generated as a skipped test with the reason `pending: <description>`. Reported as pending, never as failed. |
| `@known-gap-<platform>` | Scenario | Applies there, but **the app doesn't have the feature yet, on purpose or as a listed gap**. The description must contain `Known gap <platform>: PARITY.md §<n> "<row name>"` (lint checks it). Skipped with `known-gap: …`, reported in its own column. Remove the tag in the commit that ticks the PARITY row. |
| `@flaky-<platform>` | Scenario | Forbidden in `main`/`rewrite/native`: lint fails on it. A flaky scenario is fixed or tagged `@pending-<platform>` with the reason. |

**Undefined steps are pending, never failures.** If a platform's `Steps` registry has no entry for one of a scenario's step ids, the runtime marks the scenario `pending: step "<id>" is not implemented on <platform>` before launching the app. So a new step can be added to the vocabulary and used in a scenario before all four drivers have it, and the drivers catch up without red CI.

Status a platform gets for a scenario, in order: not applicable → `n/a`; `@known-gap-<p>` → known gap; `@pending-<p>` → pending; a step id missing from the registry → pending; otherwise run → passed, failed, or flaky (passed on the one retry).

## 5. Step vocabulary

The fixed list. `features/vocabulary.json` is the machine-readable copy that `gen.mjs` and `lint.mjs` read. This table and that file change together in one commit. `{string}` = a value in double quotes, `{int}` = a whole number, `(s)` = optional text. "Logical pixels" = CSS pixels (web), device-independent pixels (Windows), points (Apple), dp (Android). `Mod` = Ctrl on web/Windows/Android, Cmd on Mac/iPad. Then-steps **wait** for their condition (section 11); they never check once.

**Setup and app**

| Id | Phrase | Notes for drivers |
|---|---|---|
| `app.signed_in_sample` | `I am signed in with sample data` | Fresh state: new app process (web: new browser context + newly seeded user), sample data loaded, signed in as Sample User, wide layout (web 1440×900, Windows and Mac window 1440×900, iPad landscape), notes view on Sample notebook › Work › Welcome. |
| `app.restart` | `I restart the app` | Quit and relaunch (web: reload). Keeps **this scenario's** settings and data (section 6, state dir); does not reload the sample data. |
| `files.next_pick` | `the file picker will return {string}` | Value: `sample.png` or `Quarterly report.pdf`. The next open-file dialog returns `features/fixtures/<name>` without showing a system dialog (section 6). |

**Navigation and pages**

| Id | Phrase | Notes |
|---|---|---|
| `nav.open_notebook` | `I open the notebook {string}` | Notebook picker / sidebar. |
| `nav.open_section` | `I open the section {string}` | Click the section; its page list shows. |
| `nav.open_page` | `I open the page {string}` | From the page list; if the page isn't listed, open its section first (sample names are unique). Waits for the title. |
| `nav.sidebar_has_notebook` | `the sidebar shows the notebook {string}` | |
| `nav.page_list_has` | `the page list has a page {string}` | |
| `nav.page_list_lacks` | `the page list does not have a page {string}` | |
| `nav.page_is_open` | `the page {string} is open` | The open page's title reads exactly this. |
| `nav.go_back` | `I go back` | Click the toolbar's Back button (id `nav-back`), not the system Back. Waits until the button is on; fails if it stays off. |
| `nav.go_forward` | `I go forward` | Click the toolbar's Forward button (id `nav-forward`). Waits until the button is on; fails if it stays off. |
| `page.create` | `I create a new page` | The page list's add button (not a shortcut); the new page opens. |
| `page.set_title` | `I set the page title to {string}` | Click the title, select all, type, Enter. |
| `page.rename_in_list` | `I rename the page {string} to {string} in the page list` | Row menu (right-click or the row's ⋯) › Rename, select all, type, Enter. |
| `page.open_menu` | `I open the page menu` | The open page's ⋯ in its top bar. |
| `page.saved` | `the page is saved` | Waits until the save state is "saved" (no pending local edits). |
| `page.printouts` | `the page has {int} PDF printout(s)` | |

**Menus and ribbon**

| Id | Phrase | Notes |
|---|---|---|
| `menu.choose` | `I choose {string} in the open menu` | Values: `Make task`, `Plain checkbox`, `Duplicate`, `Save as template…`, `Import PDF…`, `Lock now`, `Remove lock…`, `Rename`, `Version history`. |
| `menu.has` | `the open menu has {string}` | Item visible (hidden or absent counts as not having it; disabled counts as having it). |
| `menu.lacks` | `the open menu does not have {string}` | Waits until the menu is fully open, then checks. |
| `ribbon.click` | `I click the {string} ribbon button` | Values: `Task`, `Task menu` (the arrow beside Task), `Bullets`, `Numbering`, `Table`, `Image`, `Draw`. One click (iPad: one tap); never moves the caret first. |

**Editor**

| Id | Phrase | Notes |
|---|---|---|
| `edit.click_end_of_text` | `I click at the end of the text {string}` | One click just right of the last character of the line containing the text. |
| `edit.caret_line_start` | `I place the caret at the start of line {int} of the box containing {string}` | 1-based block lines; empty lines count. Click into the box, then keys. |
| `edit.click_after_image` | `I click just after the image` | One click right of the image's bottom-right corner, inside its box. |
| `edit.click_beside_image` | `I click in the empty space beside the image` | One click (iPad: one tap) 120 px right of the image's right edge, level with its middle, inside its box. Past the 48 px beside the picture that still put the caret after it (docs/design/images.md). |
| `edit.box_at_click` | `the box containing {string} starts where I clicked` | The box's top is at most 34 px above the last noted click beside the image and not below it (not snapped to the picture's top). |
| `edit.leave_boxes` | `I take the caret out of the text boxes` | Escape until no box is in edit mode. |
| `edit.type` | `I type {string}` | Real key input through the platform's text input path (not setting a value). |
| `edit.press` | `I press {string}` | Values: `Enter`, `Backspace`, `Delete`, `Tab`, `Shift+Tab`, `Escape`, `Mod+Z`, `Mod+Shift+Z`, `Mod+A`. |
| `edit.page_contains` | `the page contains the text {string}` | Anywhere in the page's boxes. |
| `edit.page_lacks` | `the page does not contain the text {string}` | |
| `edit.box_line_count` | `the box containing {string} has {int} line(s)` | Block lines (paragraphs, list items, task lines), not wrapped lines. |
| `edit.box_line_reads` | `line {int} of the box containing {string} reads {string}` | Text of that block line, trimmed. |
| `edit.line_after_image` | `the line after the image reads {string}` | The block right after the image block. |
| `edit.no_box_focused` | `no text box has the caret` | |
| `edit.count_text_boxes` | `the page has {int} text box(es)` | |
| `edit.count_bullets` | `the page has {int} bullet item(s)` | |
| `edit.count_numbered` | `the page has {int} numbered item(s)` | |
| `edit.count_tables` | `the page has {int} table(s)` | |
| `edit.count_images` | `the page has {int} image(s)` | |
| `image.float` | `I float the image on the page` | Select the picture, then the image bar's Float on page (docs/design/images.md phase B). |
| `image.put_back` | `I put the image back in the text` | Select the picture in its picture box, then the image bar's Put back in text. |
| `image.drag_to_canvas` | `I drag the image onto the empty canvas below the boxes` | Drag the picture (iPad: long-press, then drag) to empty canvas 200 px below the lowest box. |
| `image.drag_beside_text` | `I drag the image into the blank space beside the text` | Drag the picture (iPad: long-press, then drag) 200 px right, inside its box and well right of its text. |
| `page.picture_boxes` | `the page has {int} picture box(es)` | Boxes holding only one picture, drawn without a frame. |

**Tasks**

| Id | Phrase | Notes |
|---|---|---|
| `task.shown` | `the page shows a task {string}` | A task line with exactly this title. |
| `task.count` | `the page has {int} task(s)` | Done ones included. |
| `task.click_checkbox` | `I click the checkbox of task {string}` | One full click (down + up) on the circle. |
| `task.press_checkbox` | `I press the mouse button on the checkbox of task {string}` | Down only (Android: touch down); held until the release step. |
| `task.release` | `I release the mouse button` | Up where it was pressed. |
| `task.done` / `task.not_done` | `task {string} is done` / `task {string} is not done` | |
| `task.click_title_end` | `I click once at the end of the title of task {string}` | Exactly one click. No retry clicks, no double-click: this step is the regression. |
| `task.caret_in_title` | `the caret is at the end of the title of task {string}` | |
| `task.scroll_into_view` | `I scroll until task {string} is in view` | Wheel / swipe scrolling, not a programmatic jump; the page must end up scrolled. |
| `page.note_scroll` | `I note the page scroll position` | |
| `page.scroll_unchanged` | `the page scroll position is unchanged` | Within 2 logical pixels, checked again after 500 ms without change (a late jump fails). |
| `page.badge` | `the page tasks badge shows {int}` | The badge on the open page's Tasks button. |
| `page.badge_none` | `the page tasks badge shows no count` | |

**Notifications**

| Id | Phrase | Notes |
|---|---|---|
| `inbox.open` | `I open the notifications` | The bell; the For you list shows. |
| `inbox.bell_unread` | `the notifications bell shows {int} unread` | |
| `inbox.bell_none` | `the notifications bell shows no unread count` | |
| `inbox.mark_all` | `I mark all notifications read` | |
| `inbox.clear_read` | `I clear the read notifications` | |
| `inbox.show_read` | `I show the read notifications` | "Show read (N)". |
| `inbox.dismiss` | `I dismiss the notification {string}` | The row's × (Dismiss) button, not a swipe. |
| `inbox.shows` / `inbox.lacks` | `the notifications list shows {string}` / `the notifications list does not show {string}` | Row text contains the value. |

**Locked pages, layout, ink**

| Id | Phrase | Notes |
|---|---|---|
| `lock.is_locked` | `the page is locked` | Lock screen visible; none of the page's text visible. |
| `lock.unlock` | `I unlock the page with the sample locked-notes password` | Types `lockedNotesPassword` from the sample data, presses Unlock. |
| `layout.drag_resizer` | `I drag the {string} resizer by {int} pixels` | Values: `sidebar`, `pages panel`. Real mouse (iPad: finger) drag of the edge; positive = wider. |
| `layout.note_width` | `I note the width of the {string}` | |
| `layout.wider_by` | `the {string} is {int} pixels wider than noted` | ±2. |
| `layout.width_as_noted` | `the width of the {string} is as noted` | ±2. |
| `ink.start` | `I start drawing` | Ribbon Draw, pen tool (iPad: also "Draw with finger" on). Web: the driver sets the `ink` flag before launch. |
| `ink.stroke` | `I draw a stroke across the page` | One drag of about 200 logical pixels in empty page space below the boxes. |
| `ink.stop` | `I stop drawing` | |
| `ink.count` | `the page has {int} ink stroke(s)` | |

Adding a step: needed only when no existing phrase can express the behaviour. Add it to `vocabulary.json` and this table in one commit, with an id `<area>.<verb_object>`. Implementing it on all platforms is not required in the same commit (undefined = pending), but the commit message names the step for the driver owners.

## 6. Sample data and test hooks

`features/fixtures/sample-data.json` is the one deterministic data set. Every platform loads **exactly** it at the start of every scenario. It defines:

- User Sample User; people Ana Lima, Ben Okafor, Chen Wei; workspace Sample Team; locked-notes password `bdd-locked-notes-1` (test-only, not a secret).
- Notebook **Sample notebook**: section **Work** with pages Welcome, Ribbon page, Task page, Other tasks, Long task page (60 filler lines, a task, 20 more lines), Blank line page, Image page (text then an image as the last block), Ink page (no strokes); subsection **Projects** (under Work: `"parent": "s-work"`) with page **Meeting notes**; section **Private** (private) with **Locked page** (locked; text "Secret plans").
- Tasks: on Task page "Review the launch checklist" (open), "Draft release notes" (open), "Book the team retro" (done); "Plan the offsite" on Other tasks; "Task far down" on Long task page; "Standalone errand" with no page. So the workspace has 5 open tasks and Task page has 2.
- Notifications: two unread ("Ana Lima mentioned you on Task page", "Ben Okafor assigned you Draft release notes"), one read ("Chen Wei replied on Welcome").
- Box content is a list of blocks: `paragraph`, `task` (by task id), `image` (fixture file), and `repeat` (count + template with `{n}`). Each loader converts it to its own document model (natives through the core's editor calls, web through its page API).

Changing the sample data changes every platform's starting state. Do it only together with the scenarios that rely on it, and only by adding things where possible (a new page rather than changed text on an existing one).

**Hooks each app needs** (test builds only: Debug/unpackaged builds or a test-only server flag; never in store builds):

| Hook | Web (main) | Windows | Apple (Mac, iPad) | Android |
|---|---|---|---|---|
| BDD mode with the sample data | Server route `POST /api/__test/bdd-fixture` (in `server/testHooks.ts`, mounted only with `E2E_TEST_HOOKS=1`, never in production) creates a fresh user from `sample-data.json`, uploads `sample.png`, sets the locked-notes password and lock, inserts the notifications, and returns a refresh token. The driver signs in with `signInContext`. | `NOTIVELO_SOURCE=bdd` + `NV_BDD_FIXTURES=<repo>/features/fixtures`: an offline source like `SampleNotesSource` built from `sample-data.json` (real `EditorSession`s, so edits behave as in `offline`). | Launch argument `-bddFixture YES` (with `-previewSignedIn YES`): corpus-mode source built from `sample-data.json`, which is copied into the **Debug** app bundle as `BDDFixtures/` (project.yml resource, excluded from Release and `APP_STORE`). | Intent extra `source=bdd` (debug builds only, as `offline` today, `MainActivity.kt`): an `OfflineBackend` variant built from `sample-data.json`, read from the androidTest assets (`sourceSets["androidTest"].assets.srcDir("../../../features/fixtures")`). |
| Fresh state per scenario, kept across `I restart the app` | New browser context per scenario; restart = `page.reload()`. | `NV_BDD_STATE_DIR=<temp>/<scenario-guid>`: local settings (today in memory when offline, `Data/AppSettings.cs`) and offline documents go there; restart relaunches with the same dir. | `-bddSession <uuid>`: UserDefaults suite and a container subfolder named by it; restart relaunches with the same uuid; the runtime deletes it after the scenario. | `bdd_session` extra: SharedPreferences file and files dir named by it; restart = `ActivityScenario.close()` + launch with the same session. |
| File picker override (`the file picker will return`) | Playwright `page.on('filechooser')` / `setInputFiles` (the web uses `<input type=file>`). | `NV_BDD_PICKS=["sample.png"]` (JSON array, in scenario order) at launch: each open-file dialog returns the next file from `NV_BDD_FIXTURES` instead of showing a picker. | `-bddPicks sample.png,Quarterly report.pdf` at launch: the pickers (Photos/From File… on Mac, PHPicker/document picker on iPad) return the next bundled `BDDFixtures/` file. | In-process `BddHooks.nextPicks` (the test runs in the app's process): the activity-result launchers return the next file, copied to `cacheDir/bdd/`. |
| Model readout for counts, caret, scroll, save state | Not needed (the DOM is readable; add `window.__nvBdd` only if something isn't). | A hidden UIA element `bdd-page-state` (BDD mode only). | A hidden accessibility element `bdd-page-state` (BDD mode only). | A semantics node with testTag `bdd-page-state` (BDD mode only). |

The runtime collects every `files.next_pick` argument of the scenario before launch and passes them in order (Windows `NV_BDD_PICKS`, Apple `-bddPicks`), because a native app can't take new settings after launch. The step itself then only checks that its file is next in the queue.

`bdd-page-state` value format (one string, `;`-separated, keys in any order): `title=<page title>;boxes=N;bullets=N;numbered=N;tables=N;images=N;pictureBoxes=N;tasks=N;printouts=N;ink=N;saved=0|1;scrollY=N;caret=<boxId>:<line>:<col>|none;caretTask=<taskId>:<offset>|none;titleFocus=<taskId>|none` (`titleFocus`: the task whose title field has the keyboard). The Mac adds `titleEnds=<taskId>~<boxId>~<dx>~<dy>|…`: where each drawn task title's text ends, in points from the top-left corner of the element `box:<boxId>`. A task row is one picture there with no element to aim by, so `task.click_title_end` clicks at that point; it is a place to click, never something a step asserts on. It reads the same model the renderer draws from. **Rule:** the readout is only for counts, caret, scroll and save state. Anything a user sees and acts on (menu items, the badge number, notification rows, text) is checked on the real element. Windows already does this through `ItemStatus` on boxes (`block=…;sel=…;focus=…`), and `bdd-page-state` follows that pattern.

## 7. Accessibility identifiers

Drivers find elements by these. "✓ exists" = in the code today (checked 2026-12-12); "add" = the platform engineer adds it in the driver phase (an id only, no visible change). Web uses role + accessible name (the Playwright convention in `docs/QA.md`), so its column lists names, not ids.

| Element | Canonical id | Web (role, name) on main | Windows (AutomationId) | Apple (accessibilityIdentifier) | Android (testTag) |
|---|---|---|---|---|---|
| Ribbon | `ribbon` | `toolbar` "Ribbon" | — | add `ribbon` | n/a (phone) |
| Ribbon Task | `ribbon-task` | button "Task" (exact) | ✓ `ribbon-task` | add `ribbon-task` (Ribbon.swift) | n/a (`rb-task` on tablets) |
| Ribbon Task menu (arrow) | `ribbon-task-menu` | button "More list options" (rewrite src) — check the TaskMenu label on main | ✓ `ribbon-task-menu` | add (label "Task menu" exists) | n/a |
| Ribbon Bullets | `ribbon-bulleted-list` | button name starts "Bulleted list" | ✓ `ribbon-bulleted-list` (derived from the tip, untested) | add | n/a |
| Ribbon Numbering | `ribbon-numbered-list` | button name starts "Numbered list" | ✓ `ribbon-numbered-list` (derived) | add | n/a |
| Ribbon Table | `ribbon-table` | button "Table" | ✓ `ribbon-table` | add | n/a |
| Ribbon Image | `ribbon-picture` | button "Image" | ✓ `ribbon-picture` | add | n/a |
| Ribbon Draw | `ribbon-draw` | button "Draw" (ink flag on) | ✓ `ribbon-draw` | ✓ `ink-draw` | ✓ `page-draw` |
| Text box | `box:<boxId>` | `.canvas-box` with `data-box-id` (check on main) | ✓ `box-box-<id>` (+ ItemStatus) | ✓ `box:<id>` | ✓ `box-<id>` |
| Page title | `page-title` | textbox "Page title" (check) | add `page-title` | ✓ `page-title` | add `page-title` |
| Page scroller | `page-scroll` | the canvas scroll container (check) | add `page-scroll` (ScrollPattern) | ✓ `page-scroll` | add `page-scroll` |
| Page menu button | `page-options` | button "Page options" / page ⋯ (check on main) | ✓ `page-options` | add `page-options` | ✓ `page-options` |
| Page menu: Duplicate | `menu-duplicate` | menuitem "Duplicate" | ✓ `menu-duplicate` | add (today found by title) | ✓ `page-option-duplicate` |
| Page menu: Save as template… | `menu-save-template` | menuitem "Save as template…" | ✓ `menu-save-template` | add | ✓ `page-option-save-template` |
| Page menu: Lock now / Remove lock… | `menu-lock-now` / `menu-remove-lock` | menuitem "Lock now" / "Remove lock…" | ✓ both | add | ✓ `page-option-lock-now` / `page-option-remove-lock` |
| Page menu: Import PDF… | `menu-import-pdf` | menuitem "Import PDF…" (main `PageView.tsx`) | ✓ `menu-import-pdf` | add (title `L10n.pageMenuImportPdf`) | ✓ `page-option-import-pdf` |
| Notebook picker | `notebook-picker` | button with the notebook name (check) | ✓ `notebook-picker`, entries `notebook-<slug>` | add | add |
| Section row | `section-row-<sectionId>` | treeitem / link with the section name | ✓ `section-row-<id>` | add | add |
| Page row (+ its ⋯) | `page-row-<pageId>` / `page-more-<pageId>` | row link with the title; "Page options" button | ✓ both | ✓ `sidebar-page:<id>` (keep; add `page-more-<id>`) | add both |
| New page button | `page-add` | button "New page" (check) | add `page-add` | add | add |
| Task line | `task:<taskId>` | `group` "Task: {title}" | add | add | add |
| Task checkbox | `task-check:<taskId>` | `checkbox` "Complete task" / "Mark as not done" inside the group | add (value = done/open) | add (VoiceOver checkbox from Mac audit 32: add the id) | add |
| Task title | `task-title:<taskId>` | textbox "Task title" inside the group | add | add | add |
| Page Tasks button + badge | `page-tasks-button` | button "Tasks on this page" + `.panel-badge` text | ✓ `page-tasks-button`; add the count to its ItemStatus `open=N` (the badge Border has no id) | add `page-tasks-button`, value = count | ✓ `page-tasks-button`; add the count as `stateDescription` |
| Notifications bell | `rail-bell` | button "Notifications" / "Notifications, N unread" | ✓ `rail-bell` (ItemStatus `unread=N`) | add `rail-bell`, value `unread=N` | add `rail-bell` (or the inbox tab) |
| Inbox: Mark all read | `inbox-mark-all` | button "Mark all read" | ✓ `inbox-mark-all` | add | ✓ `inbox-mark-all` |
| Inbox: Clear read | `inbox-clear-read` | button "Clear read" | ✓ `inbox-clear-read` | ✓ `inbox-clear-read` | ✓ `inbox-clear-read` |
| Inbox: Show read (N) | `inbox-show-read` | button "Show read (N)" | ✓ `inbox-show-read` | ✓ `inbox-show-read` | ✓ `inbox-show-read` |
| Inbox row / its Dismiss | `inbox-item-<id>` / `inbox-dismiss-<id>` | `listitem`; button "Dismiss" in it | ✓ `inbox-item-<id>`; add `inbox-dismiss-<id>` | add both | ✓ `inbox-item-<id>` / `inbox-dismiss-<id>` |
| Lock screen, password, Unlock | `lock-screen`, `lock-password`, `lock-unlock` | "Locked-notes password" field, button "Unlock" | add (check `Views/` lock screen) | add | add |
| Sidebar resizer | `sidebar-resizer` | `separator` "Resize sidebar" (`aria-valuenow` = width) | add (grip in `ShellView.xaml.cs` has no id); value = width | add (`ResizableSidebar.swift` has label and value "N points") | ✓ `sidebar-resizer` (tablet only) |
| Page list resizer | `pages-resizer` | `separator` "Resize pages panel" | add | add | n/a |
| Ink layer | `ink-overlay` | testids `canvas-surface`, `ink-over`, `ink-under` (`61-ink.spec.ts`) | ✓ `ink-overlay` (ItemStatus) | add `ink-overlay`, value `strokes=N` | n/a for now |
| PDF printout | `printout-<n>` | the printout element (check `src/printout/` on main) | add (Windows shows printouts only when printing, PARITY §17 **B**: count through `bdd-page-state`) | add | add |
| Save state | `save-state` | the SaveIndicator text | through `bdd-page-state` `saved=` | same | same |
| BDD readout | `bdd-page-state` | — | add | add | add |

Ids are not translated and never shown. Names (web) come from the English locale: the BDD web run uses `locale: 'en-US'` as the e2e suite does.

## 8. Platform drivers

Each driver is a `Steps` registry (step id → function), a runtime (section 9) and the hooks from section 6. Undefined ids are pending, so a driver can land with five steps and grow.

### Web: Playwright Test, on `main`

- Files: `tests/bdd/web/steps.ts` (registry: `export const steps: Record<string, (w: World, ...args: string[]) => Promise<void>>`), `tests/bdd/web/world.ts` (per-scenario state: page, user, noted values), `tests/bdd/web/runtime.ts`, generated `tests/bdd/web/.gen/<feature>.spec.ts`.
- Config: `playwright.bdd.config.ts`, a copy of `playwright.config.ts`'s main server with `E2E_TEST_HOOKS=1`, `NODE_ENV=test` (needed for the fixture route), one project `bdd-web` (Desktop Chrome 1440×900, `timezoneId: 'UTC'`, `locale: 'en-US'`), `retries: 1`, `workers: 2`, reporters `list`, `html`, `['junit', { outputFile: 'bdd-out/web/junit.xml' }]`. Kept apart from `playwright.config.ts` so `npm run test:e2e` is unchanged.
- Sample data: `POST /api/__test/bdd-fixture` (section 6) per scenario, then `signInContext(context, user)` from `tests/e2e/helpers.ts`. Each scenario has its own user, so scenarios run in parallel against one server.
- Ink: the driver sets `localStorage.noteapp.flags.ink = '1'` in an init script, as `61-ink.spec.ts` does.
- Pending/skip: the generated test calls `test.skip(true, 'pending: …')`. The undefined-step check runs before the fixture is created.
- Run: `node scripts/bdd/gen.mjs --platform web --out tests/bdd/web/.gen && npx playwright test -c playwright.bdd.config.ts`.

### Windows: FlaUI in `Notivelo.Windows.UiTests`

- Files: `apps/windows/Notivelo.Windows.UiTests/Bdd/BddRuntime.cs`, `Bdd/Steps.cs` (registry `Dictionary<string, Action<BddWorld, string[]>>`), `Bdd/BddWorld.cs` (wraps `AppHost`), generated `Bdd/Generated/<Feature>.g.cs`. Same project and `AppHost` as the existing 209 tests. No new project, so `Harness.cs` is reused as it is.
- Packages to add: `Xunit.SkippableFact` (runtime skip with a reason in xunit 2), `JunitXml.TestLogger` (JUnit output).
- Launch: `AppHost.Launch` with `NOTIVELO_SOURCE=bdd`, `NV_BDD_FIXTURES`, `NV_BDD_STATE_DIR`, `NV_BDD_PICKS`, window 1440×900. `AppHost` waits for boxes `a` and `b` today; BDD mode waits for `page-title` = "Welcome" instead (add a `readyWhen` parameter).
- Waits: `AppHost.Wait` / `Box.WaitFor` (100 ms polling); every Then uses them with the 10 s step timeout.
- Generated tests carry `[Trait("Category","bdd")]`. The existing CI filter becomes `FullyQualifiedName!~LookShots&Category!=bdd`. BDD runs `--filter Category=bdd`.
- Runs on the self-hosted `notivelo-win-ui` runner (section 12), only while repository variable `NV_WIN_UI_RUNNER` is `true`: FlaUI needs an interactive, unlocked desktop, and on the development PC injected Shift and Ctrl+Alt+N failed (docs/ci/local-runners.md on `ci/local-runners`, 2026-12-11), so see docs/ci/self-hosted-rewrite.md for the workaround and what still fails.
- Run: `node scripts/bdd/gen.mjs --platform windows --out apps/windows/Notivelo.Windows.UiTests/Bdd/Generated && dotnet test apps/windows/Notivelo.Windows.UiTests/Notivelo.Windows.UiTests.csproj -c Release --filter Category=bdd --logger "junit;LogFilePath=$BDD_OUT/windows/junit.xml"`.

### Mac and iPad: XCUITest, generated XCTest cases

- **There is no Mac UI test target today** (`project.yml`: `NotiveloUITests` is iOS only; the `NotiveloMac` scheme has no `test:`). Add two UI test targets that share sources:
  - `NotiveloBddTests` (`bundle.ui-testing`, iOS, test host `Notivelo`, sources `BddTests/`), in a new scheme `NotiveloBdd`;
  - `NotiveloMacBddTests` (`bundle.ui-testing`, macOS, test host `NotiveloMac`, sources `BddTests/`), in a new scheme `NotiveloMacBdd`.
  Separate from `NotiveloUITests`, so the scroll test and `[only A,B]` keep working unchanged.
- Files: `apps/apple/BddTests/BddRuntime.swift`, `BddTests/Steps.swift` (registry `[String: (BddWorld, [String]) throws -> Void]`; `#if os(macOS)` only where input differs, e.g. hover and right-click on Mac, tap and press on iPad), `BddTests/BddWorld.swift` (the `XCUIApplication`, noted values), generated `BddTests/Generated/<Feature>.swift`. Generation runs **before** `xcodegen generate`, because XcodeGen lists the files.
- Launch: `-previewSignedIn YES -bddFixture YES -bddSession <uuid> -bddPicks <list> -theme light` (+ `-lookLandscape YES` on iPad), as the look and scroll tests launch.
- iPad: XCUITest taps, swipes and the iPad hardware keyboard simulation (`typeText`, `typeKey(_:modifierFlags:)`). Ink uses "Draw with finger" (`ink-finger`), because Pencil can't be simulated. Mac: `XCUIElement.click()`, `rightClick()`, `typeKey`, `press(forDuration:thenDragTo:)` for drags.
- Not possible in XCUITest: hold the mouse button down, inspect, then release. So "ticks on release" is `@pending-mac @pending-ipad`, and Apple covers it with a unit test of the tick gesture handler.
- Pending/skip: `throw XCTSkip("pending: …")`. JUnit: `node scripts/bdd/xcresult-junit.mjs <xcresult> > junit.xml` (reads `xcrun xcresulttool get test-results tests --format json`; skipped tests carry the skip message).
- Destinations: iPad = the newest "iPad Air 11-inch" simulator (as `scroll-test.sh` picks), landscape; Mac = `platform=macOS`. Mac UI tests need the runner's Accessibility permission for the test runner. The self-hosted Mac has to be granted it by hand (host setup, kept outside this repository); if `xcodebuild test` reports "not authorized for UI automation", the Mac column reports a setup failure, not app failures (the summary shows it as `setup failed`).
- Run: `xcodebuild test -project Notivelo.xcodeproj -scheme NotiveloBdd -destination "platform=iOS Simulator,id=$IPAD" -resultBundlePath $BDD_OUT/ipad.xcresult CODE_SIGNING_ALLOWED=NO`, then the same with `-scheme NotiveloMacBdd -destination platform=macOS`.
- **As built (phase 2, `casa/d33b2e10-bdd-driver-apple-mac-ipa`).** BDD mode lives in `apps/apple/Sources/Shared/Bdd/Bdd.swift` (`Bdd.on` is the constant `false` in Release, so TestFlight and App Store builds have no hooks). The shell runs in corpus mode with the tree, tasks, notifications and locked-notes password from `sample-data.json` (`BddStore`). Pages open **live on an offline core**: `Core.withStore` with a store in `Application Support/BDD/<-bddSession>/` and `resumeOffline` against an unreachable server, seeded on first open with the page's document. The documents come from `apps/apple/scripts/bdd-fixtures.ts` (the corpus builder's schema and y-prosemirror conversion), which `bdd.yml` runs into the gitignored `apps/apple/BDDFixtures/` before xcodegen; project.yml bundles that folder only when it exists. Typing, lists, tables, task lines, ink and printouts therefore go through the same `LivePage` calls as a real page, and stay across leaving and reopening the page and across a restart (same session). Tree changes (new page, rename), ticks and the unlock are handled by `BddStore`; pictures are drawn with the corpus picture (no upload). `bdd-page-state` carries the section 6 keys plus `taskList=<id>~<title>~<0|1>|…` and `lines=<boxId>~<line>~<line>|…` (block lines; an image is `[image]`), which the steps use for text, line and task checks. A new `-bddSession` wipes the app's UserDefaults domain and other sessions' folders; the same one (restart) keeps them. iPad: the runtime turns the simulator to landscape (`XCUIDevice.orientation`); Mac: `-NVWindowSize 1440x900`. Clicks in text use equal-height block lines inside the box's frame (`Driver.clickInBox`).
- **Core calls a full writable sample source would need** (instead of `BddStore` for the tree, tasks and inbox; a crates/ change): exported store writers such as `Core.seedStore(workspaces, trees, tasks, pageDocs, notifications)` over nv-store's `put_workspaces` / `put_tree` / `put_tasks` / page documents, plus offline task ticks (`set_task_done` already queues) and local notifications. Not needed for the scenarios today.

### Android: Compose UI test (JUnit4) on the emulator

- Files: `apps/android-native/app/src/androidTest/kotlin/com/notivelo/app/bdd/BddRuntime.kt`, `Steps.kt` (registry `Map<String, (BddWorld, List<String>) -> Unit>`), `BddWorld.kt` (built like `OfflineTestBase`: `createEmptyComposeRule()`, `ScreenshotOnFailure`, `waitFor`). Generated `app/build/generated/bdd/androidTest/kotlin/com/notivelo/app/bdd/gen/<Feature>Bdd.kt`, added with `android.sourceSets["androidTest"].kotlin.srcDir(layout.buildDirectory.dir("generated/bdd/androidTest/kotlin"))` in `app/build.gradle.kts`.
- Launch: `ActivityScenario` with extras `source=bdd`, `bdd_session=<uuid>`; picks through `BddHooks.nextPicks` (same process).
- Device: the existing AVD (API 34, x86_64, `pixel_6`, cached in `android-native.yml`). Phone layout: no ribbon and no side panels, so `ribbon.feature` and `layout.feature` aren't tagged `@android`. A tablet AVD can be added later if Devon wants Android tablet coverage. It would need a second cached AVD and its own scenarios tagged `@android-tablet`.
- Press and release: `performTouchInput { down(center) }` … `up()`, so "ticks on release" runs on Android.
- Pending/skip: `org.junit.Assume.assumeTrue("pending: …", false)`; the instrumentation runner reports it as skipped in its JUnit XML.
- Run (inside the emulator runner action): `./gradlew connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.package=com.notivelo.app.bdd.gen`; results in `app/build/outputs/androidTest-results/connected/**/TEST-*.xml`. In bdd.yml this is `apps/android-native/scripts/bdd-android.sh` (APKs left installed to pull `skips.tsv`, `flaky.txt` and `shots/` from the app's external files, then uninstalled).
- As built (2026-12-13): the BDD source is `data/BddBackend.kt` (each box a real core `EditorSession` seeded with the sample blocks as editor JSON); `bdd_session` selects a per-process `BddHooks.Session` (backend + session store) instead of a SharedPreferences file, which is enough for a restart because the test runs in the app's process; the generated tests have no rules, so `BddRuntime` wraps each attempt in its own `createEmptyComposeRule()`; the readout carries `session=<id>` first so the driver ignores an earlier scenario's activity. Phone mapping: "sidebar" = the drawer, "page list" = the section's list (else the drawer's tree), the page menu = the page bar's right-hand ⋯ (the left one is the Tasks menu). Printouts are counted from `PageHandle.insertPrintout` calls (the phone has no printout layer).

## 9. Generated code and the runtime

The generator emits one test per scenario. Its name is `<Feature> › <Scenario>`; its method name is the snake-cased scenario name, unique within the class. Each test carries its tags as traits/annotations where the platform has them, and contains the status and the steps as data. Example (Windows):

```csharp
// <auto-generated> by scripts/bdd/gen.mjs from features/tasks.feature. Do not edit.
public sealed class Bdd_Tasks
{
    [SkippableFact(DisplayName = "Tasks on a page › Ticking a task does not scroll the page")]
    [Trait("Category", "bdd")][Trait("Tag", "smoke")]
    public void Ticking_a_task_does_not_scroll_the_page() => BddRuntime.Run(
        feature: "tasks", scenario: "Ticking a task does not scroll the page", skip: null,
        steps: new BddStep[] {
            new("app.signed_in_sample"), new("nav.open_page", "Long task page"),
            new("task.scroll_into_view", "Task far down"), new("page.note_scroll"),
            new("task.click_checkbox", "Task far down"), new("task.done", "Task far down"),
            new("page.scroll_unchanged") });
}
```

`skip` is `null` or a string starting `pending:` or `known-gap:`, worked out by the generator from the tags (section 4). Every platform's `Run` does the same thing:

1. `skip` set → skip with that message.
2. Any step id missing from the registry → skip with `pending: step "<id>" is not implemented on <platform>`.
3. Attempt 1: run the steps in order with a fresh world (the first step launches the app). On failure: screenshot `<feature>--<scenario>--1.png` and the app log into `$BDD_OUT/<platform>/shots/`, close the app, then attempt 2 with a fresh world.
4. Attempt 2 passes → the test passes, and the runtime appends `<platform>\t<feature> › <scenario>` to `$BDD_OUT/<platform>/flaky.txt`. Attempt 2 fails → the test fails with attempt 2's error, both screenshots kept.
5. The failure message names the step: `step 4 "I click the checkbox of task "Task far down"" (task.click_checkbox): <error>`.

Web uses Playwright's own `retries: 1` instead of step 3/4 (same effect; Playwright reports `flaky` itself). The summary reads that from the JUnit/JSON output.

## 10. Reporting

- Each platform writes JUnit XML to `bdd-out/<platform>/junit.xml` (Apple: `mac` and `ipad` separately), plus `flaky.txt` and `shots/`, uploaded as artifact `bdd-<platform>` (14 days).
- `scripts/bdd/summary.mjs bdd-out/` reads them all and writes `bdd-out/summary.md`, appends it to `$GITHUB_STEP_SUMMARY`, and uploads it as artifact `bdd-summary`. A skipped test is classified by its message prefix: `pending:` → pending, `known-gap:` → known gap.

```markdown
## BDD: 31 scenarios, release v1.6.0 (web a1b2c3d, native e4f5a6b)

| Platform | Passed | Failed | Flaky | Pending | Known gap | n/a | Time |
|---|---|---|---|---|---|---|---|
| web     | 30 | 0 | 0 | 1 | 0 | 0 | 4m 10s |
| windows | 29 | 1 | 1 | 0 | 0 | 0 | 14m 02s |
| ...

### Failed
- windows · Tasks on a page › Ticking a task does not scroll the page — step 6 (page.scroll_unchanged): moved 212 px [shot]

### Flaky (passed on retry)
- windows · Ribbon buttons › The Table button inserts a table at the caret

### Pending and known gaps
- android · Locked pages › A locked page opens on its lock screen — known gap: PARITY.md §11 "Lock / unlock a private page"
```

- Exit code of the summary job: 1 if any platform has a failed scenario or a platform job didn't produce results (build failure, `setup failed`). Otherwise 0. Pending, known gap and flaky never fail it; flaky ones are listed so they get fixed.

## 11. Anti-flake rules

1. **No fixed sleeps.** No `Thread.Sleep`, `sleep()`, `waitForTimeout`, `Task.Delay` in drivers. Every wait is a condition with a timeout: web `expect(...).toPass()` / `expect.poll` / locator assertions, Windows `AppHost.Wait` / `Box.WaitFor`, Apple `waitForExistence` / an `XCTNSPredicateExpectation` helper, Android `waitFor` / `waitUntil`. The only time-based check is `page.scroll_unchanged`'s 500 ms "still unchanged" window, which is a stability check, not a wait for something to happen.
2. **Timeouts:** app launch 60 s, each step 10 s (web: 7 s expect, as e2e), a scenario 90 s. A timeout error says what it waited for.
3. **Fresh app state per scenario**: new process (web: new context and new user), new state dir/session, sample data loaded again. No ordering between scenarios; any order or subset must pass.
4. **At most one retry**, reported as flaky. Never more. Flaky scenarios are fixed within the week or tagged `@pending-<platform>` with the reason, never left as flaky.
5. **Act like a user:** click visible elements, type through the keyboard path, drag with the mouse. No calling app internals in When-steps. Then-steps may use `bdd-page-state` only for counts, caret, scroll and save state (section 6).
6. **No hover-only paths** when another way exists (right-click a row instead of its hover-revealed ⋯; `docs/QA.md`).
7. **Wait for stillness before menu clicks:** a menu is "open" when its items have stopped moving (two equal bounding rectangles 100 ms apart). This is the Windows code-language flake fix (015ec41f), made general.
8. **Deterministic environment:** UTC, en-US, light theme, fixed window size, animations off (Android `disable-animations: true`; iOS `UIView.setAnimationsEnabled(false)` in BDD mode; Windows/web reduce-motion), no network on native (BDD sources are offline).
9. **One Apple run at a time** (NOTES.md): the Apple BDD job has its own concurrency group `apple-bdd-<ref>`. It must not use `apple-native.yml`'s workflow-level group `apple-native-<ref>`: a run of `apple-native.yml` holds that group, so a `bdd` job it calls would wait for its own workflow (deadlock). Callers keep one Apple job at a time with `needs:` (bdd after checks); a manual BDD run is not started while an `apple-native.yml` run of the same ref is running.

## 12. CI

**Where each platform runs**

| Platform | Runner | Why | Budget |
|---|---|---|---|
| web | self-hosted Linux (`notivelo-linux`); `main`'s `release.yml` can ask for `ubuntu-latest` (see `main`'s docs/ci/self-hosted-main.md) | Same as e2e: Chromium + the Node server | 25 min job incl. build; BDD run ≤ 10 min |
| windows | self-hosted `notivelo-win-ui` | FlaUI needs an interactive, unlocked desktop | build ~15 min + BDD ≤ 25 min |
| mac + ipad | the self-hosted Mac (`notivelo-mac`, `xcode-26`), one job running both destinations in sequence | One Apple run at a time; concurrency group `apple-bdd-${{ ref }}` (not `apple-native-…`, which would deadlock a caller that holds that group) | build ~15 min + iPad ≤ 25 min + Mac ≤ 25 min |
| android | self-hosted Linux with KVM (`notivelo-linux`, `kvm`), `reactivecircus/android-emulator-runner@v2.35.0`, the cached AVD from `android-native.yml` | As the existing emulator UI tests | build ~12 min + BDD ≤ 25 min |

If a platform's BDD step passes 25 min, the scenarios move into shards (web `--shard`, Windows two filters by feature, Apple iPad and Mac as two jobs; only if the "one Apple run at a time" rule allows it). The budget is not raised.

**`.github/workflows/bdd.yml`** (reusable; on both `main` and `rewrite/native`):

```yaml
name: BDD
on:
  workflow_dispatch:
    inputs:
      platforms: { type: choice, options: [all, web, windows, apple, android], default: all }
      suite:     { type: choice, options: [smoke, all], default: all }
      ui_suites: { type: boolean, default: false, description: 'Also run the platform''s existing slow UI suite in the same job (FlaUI, emulator, XCUITest, Playwright e2e)' }
      web_ref:      { type: string, default: main }
      native_ref:   { type: string, default: '' }   # '' = the ref this run was started on
      features_ref: { type: string, default: '' }   # '' = native_ref
  workflow_call:
    inputs:
      platforms:    { type: string, default: all }  # 'all' or a list such as 'web,windows,apple'
      suite:        { type: string, default: all }
      ui_suites:    { type: boolean, default: false } # release gates call e2e.yml / apple-checks.yml / windows-uitest separately
      web_ref:      { type: string, required: true }
      native_ref:   { type: string, required: true }
      features_ref: { type: string, default: '' }
permissions: { contents: read }
jobs:
  web:      # if: platforms is all or contains web; runs-on: notivelo-linux
    # checkout web_ref; checkout features_ref (features/ + scripts/bdd/) into .bdd/; npm ci;
    # gen --platform web; npx playwright test -c playwright.bdd.config.ts; [ui_suites] npx playwright test (tests/e2e)
  windows:  # runs-on: notivelo-win-ui; checkout native_ref + .bdd/; core + unpackaged app (steps from windows.yml windows-uitest);
    # gen --platform windows; dotnet test --filter Category=bdd; [ui_suites] the FlaUI suite (Category!=bdd, LookShots as today)
  apple:    # runs-on: notivelo-mac, xcode-26; concurrency: apple-bdd-${{ inputs.native_ref || github.ref }} (cancel-in-progress: false)
    # core xcframework; gen --platform apple; xcodegen; NotiveloBdd on iPad; NotiveloMacBdd on macOS; [ui_suites] scroll-test.sh
  android:  # runs-on: notivelo-linux, kvm; cached AVD; gen --platform android;
    # connectedDebugAndroidTest (package com.notivelo.app.bdd.gen); [ui_suites] the rest of connectedDebugAndroidTest
  summary:  # needs: [web, windows, apple, android]; if: always(); download bdd-*; node .bdd/scripts/bdd/summary.mjs; fail on failed/missing
```

Each platform job uploads `bdd-<platform>` with `if: always()`, and only `summary` decides pass or fail. That way one platform's failure never hides another platform's results. Every job in `bdd.yml` runs on a self-hosted runner (the Windows job only while `NV_WIN_UI_RUNNER` is `true`), and `bdd.yml` has no `pull_request` trigger, so fork code can't reach a runner through it. Manual runs need write access. A job added with a `pull_request` trigger needs the fork guard (`github.event.pull_request.head.repo.full_name == github.repository`, never `pull_request_target`).

On `rewrite/native` the web job checks out `web_ref` (default `main`), because the `src/` copy on the native branch is the v1.5.13 fork and lacks later web features (Import PDF, Clear read).

**Release gates**

TestFlight is **not** a release gate (Devon, 2026-12-12: TestFlight is the dev-testing loop and must stay fast). A `[testflight]` push or a TestFlight dispatch of `apple-native.yml` is build + unit tests + upload only; no BDD and no slow suite runs there, on any platform. The gates are:

- **Full release on `main`** (`scripts/release.sh` → `release.yml`, also with `--store`): the web e2e suite already runs as job `e2e` (the reusable `e2e.yml`, PR #306) and `promote` needs it. BDD is a **separate** job next to it, both after `plan`:
  ```yaml
  e2e:                       # exists (e2e.yml)
    needs: plan
    uses: ./.github/workflows/e2e.yml
    with: { ref: ${{ needs.plan.outputs.sha }} }
  bdd:
    needs: plan
    uses: ./.github/workflows/bdd.yml
    with:
      platforms: web${{ needs.plan.outputs.windows == 'true' && ',windows' || '' }}${{ needs.plan.outputs.apple == 'true' && ',apple' || '' }}${{ needs.plan.outputs.android == 'true' && ',android' || '' }}
      web_ref: ${{ needs.plan.outputs.sha }}
      native_ref: ${{ needs.plan.outputs.native_sha }}
      features_ref: ${{ needs.plan.outputs.native_sha }}
      # ui_suites stays false: e2e is its own job, and the native slow suites gate the store paths below
  promote:
    needs: [plan, e2e, bdd]
  ```
  Web always runs. Each native platform runs when that target is released. `promote`, `tag` and `apps` wait for both, so a failed scenario stops the release before anything goes to prod or a store. Re-running the release after a fix runs the tests again. `release.sh`'s watch already lists `e2e…` and `bdd…` jobs first. This adds about 40 min (Apple is the longest) to a release.
- **Store releases** (`scripts/release.sh --store` → `release.yml` `store=true`, which starts the store builds after `promote`):
  - **App Store + Mac App Store**: `apple-release.yml` with `submit=true` runs `checks` (the reusable `apple-checks.yml`: XCUITests incl. the scroll test, Mac/iPad look shots, against the release's native commit) before `build`; `build` (archive, upload) and so `submit` need it. The Apple BDD scenarios join as a `bdd` job (`platforms: apple`, same `if:` as `checks`) and `build` `needs: [source, checks, bdd]`.
  - **Windows Store package** from `rewrite/native`: `windows.yml` `store_package=true`; `windows-store` `needs: windows-uitest` (later `[windows-uitest, bdd]`). `desktop.yml`'s Store MSIX on `main` has no FlaUI gate yet (follow-up in docs/ci/test-policy.md).
  - **Android**: no store job yet; a future one `needs: [ui-tests, bdd]`.
- **On demand:** `bdd.yml` by `workflow_dispatch` (per platform or all; `ui_suites` optional, off by default, to add the platform's existing slow suite in the same job), and each workflow's own slow suite with `run_ui_tests`. `apple-native.yml` may get a dispatch-only `bdd` job (same `if:` as `checks`: manual run, `testflight` off) in `apple`'s ordering `needs`, never as a gate.
- **Gate semantics, everywhere:** failed = blocks. Pending, known gap, n/a = allowed, listed in the summary. Flaky (passed on retry) = allowed, listed. A platform job that doesn't finish (build broken, simulator didn't boot, Mac UI automation not authorised) = blocks. An infrastructure failure can be re-run, but it is never treated as passed.

## 13. When tests run (trigger policy)

Devon's rule (2026-12-12): **"Tests should only run on demand or on full releases - keep development cycles fast."**

- The BDD suite and the existing **slow** suites (FlaUI `windows-uitest`, the Android emulator UI tests, the Apple look/scroll/UI checks, the web Playwright e2e) run **only** by `workflow_dispatch` (on demand, per platform or all) and as part of **full releases**: `scripts/release.sh` → `release.yml` on main (web/server; `e2e` + `bdd` before `promote`) and the store releases (`release.sh --store` → `apple-release.yml` submit; the Windows Store package). **TestFlight is not a release**: a `[testflight]` push or TestFlight dispatch is build + unit tests + upload only, ungated.
- Ordinary pushes and pull requests run only the **fast** checks: build, unit tests, typecheck, i18n and licence lint, and the BDD lint (`node scripts/bdd/lint.mjs`, seconds, no app).
- Release runs run the **full set** for what they ship and **gate** on it.
- Self-hosted runners never run fork or untrusted PR code (the fork guard stays on every job that can land on `notivelo-win`).

The per-workflow details (exact `if:` conditions and job names) are in **[docs/ci/test-policy.md](../ci/test-policy.md)**, written separately. This is the summary the drivers and the CI change must match:

| Workflow (branch) | Push / PR (fast) | workflow_dispatch (on demand) | Full release |
|---|---|---|---|
| `bdd.yml` (both) | — | BDD per platform or all; `ui_suites` optional (off by default) | called by `release.yml` (main; job `bdd` next to `e2e`, `promote` needs both) and by `apple-release.yml` on store releases (`build` needs it); gates. Not called on TestFlight runs. |
| `e2e.yml` (main) | — (`ci.yml`'s PR `e2e` status passes at once) | by hand | called by `release.yml` (`promote` needs it) and by `ci.yml` on a tag |
| `ci.yml` (main) | `check` (typecheck, vitest, build), `check (postgres)`, `docker`; **e2e removed from PRs** | `gh workflow run ci.yml` (incl. the e2e suite) or `e2e.yml` | e2e via `e2e.yml` (above) |
| `windows.yml` (rewrite) | — (dispatch and `workflow_call` only) | `windows` (build + `Notivelo.Windows.Tests` unit tests), `windows-installer`; `windows-uitest` (FlaUI) with `run_ui_tests` (default off) | `store_package=true`: `windows-store` needs `windows-uitest` and `bdd` |
| `android-native.yml` (rewrite) | `android` (APK, JVM unit tests); a `[testflight]` push is the same | Paparazzi look shots + `ui-tests` (emulator) with `run_ui_tests` | none yet (a future store job needs `ui-tests`, `bdd`) |
| `apple-native.yml` (rewrite) | `apple` build gate; on `[testflight]` also the 1.99.x upload, **not gated** | `checks` (reusable `apple-checks.yml`) with `run_ui_tests`, only with `testflight` off; `looks` adds the screenshots | — (TestFlight is not a release) |
| `apple-release.yml` (main) | — | `run_ui_tests` runs `checks` before the (optional) upload | store release (`submit=true`): `checks` (`apple-checks.yml`, later `bdd`) gate `build` → `submit` |
| `rewrite.yml` (rewrite) | editor suite (TipTap, headless Chromium; seconds, counts as unit-level) | yes | — |
| `rust.yml`, `windows-core.yml`, `android-core.yml` | cargo fmt/clippy/test, core smoke tests (unit-level) | yes | — |
| `licences.yml` | cargo-deny, i18n-native (+ BDD lint added here, on `features/**`, `scripts/bdd/**`) | yes | — |
| `desktop.yml`, `mobile.yml`, `microsoft-store.yml` (main) | — | as today | started by `release.yml` after `promote` (so after `e2e` and `bdd` passed) |

The commit-message tags `[checks]`, `[looks]` and `[uitests]` are **removed** (dispatch only); they start nothing (open point 1, decided).

## 14. Scenario status per platform

Expected **first** status once each driver exists, from the code and PARITY.md as of 2026-12-12. "impl" = the driver implements it and it is expected to pass. If it then fails, that's a real finding: fix the app, or tag `@known-gap-<p>` with the PARITY row. "pending" = `@pending-<p>` in the feature file. "gap" = `@known-gap-<p>`. "n/a" = not tagged for that platform. Mac rows all depend on the new `NotiveloMacBddTests` target. Until it exists every Mac scenario reports pending (undefined steps).

| # | Feature › Scenario | web | windows | mac | ipad | android | Notes |
|---|---|---|---|---|---|---|---|
| 1 | Smoke › The app opens signed in on the sample data | impl | impl | impl | impl | impl | BDD fixture loader on every platform |
| 2 | Smoke › Open a notebook, a section and a page | impl | impl | impl | impl | impl | Android/Apple: add tree row ids |
| 3 | Smoke › Create a new page and give it a title | impl | impl | impl | impl | impl | Android fixed (fix/android-bdd-bugs): Enter's key release reached the phone top bar's Back after the title let go of focus |
| 4 | Smoke › Typed text stays after leaving and reopening the page | impl | impl | impl | impl | impl | |
| 5 | Smoke › Rename a page from the page list | impl | impl | impl | impl | impl | |
| 6 | Ribbon › The Task button makes the current line a task | impl | impl | impl | impl | n/a | phones: no ribbon (PARITY §2 ✗) |
| 7 | Ribbon › The Task menu opens with its task commands | impl | impl | impl | impl | n/a | PARITY §6 Notes ribbon Task menu |
| 8 | Ribbon › The Bullets button makes the current line a bullet item | impl | impl | impl | impl | n/a | Mac regression |
| 9 | Ribbon › The Numbering button makes the current line a numbered item | impl | impl | impl | impl | n/a | Mac regression |
| 10 | Ribbon › The Table button inserts a table at the caret | impl | impl | impl | impl | n/a | Mac regression |
| 11 | Ribbon › The Image button inserts a picture into the box being edited | impl | impl | impl | impl | n/a | file-picker hook |
| 12 | Ribbon › The Image button inserts a picture when no box is being edited | pending | impl | impl | impl | n/a | Mac fix 2a1d7e32, Windows port 48579515; web behaviour unverified ("Click in a page to format") |
| 13 | Editor › Typing right after an image adds text after it | impl | impl | impl | impl | impl | |
| 14 | Editor › Enter after an image starts a new line under it | impl | impl | impl | impl | impl | |
| 15 | Editor › Backspace on a blank line removes the line | impl | impl | impl | impl | impl | PARITY §4 Backspace/Enter leave a block |
| 16 | Tasks › One click on a task's text puts the caret there | impl | impl | impl | impl | impl | fix/task-click-cursors; Android fixed (fix/android-bdd-bugs): the first tap on a drawn title focuses that title (TitlePress) |
| 17 | Tasks › Ticking a task does not scroll the page | impl | impl | impl | impl | impl | needs `page-scroll` / `scrollY` |
| 18 | Tasks › A task ticks when the click is released, not when the button goes down | impl | impl | pending | pending | impl | XCUITest can't hold and inspect; Apple unit test instead (08d6f83f) |
| 19 | Tasks › The page Tasks badge counts only this page's open tasks | impl | impl | impl | impl | impl | fix ca18b7bb (Apple); Windows/Android: expose the count |
| 20 | Tasks › Ticking a task lowers the page Tasks badge | impl | impl | impl | impl | impl | |
| 21 | Notifications › Mark all read clears the unread count | impl | impl | impl | impl | impl | fixture notifications in each offline source |
| 22 | Notifications › Clear read removes read notifications | impl | impl | impl | impl | impl | Rewritten 2026-12-13: every platform (web included: `POST /notifications/clear-read` deletes them) removes read notifications; Android Clear read added (fix/android-bdd-bugs) |
| 23 | Notifications › Dismiss one notification | impl | impl | impl | impl | impl | Android: the row's × (fix/android-bdd-bugs); a swipe only marks read |
| 24 | Locked pages › A locked page opens on its lock screen | impl | impl | impl | impl | gap | PARITY §11: opening a locked page not built on Android |
| 25 | Locked pages › The page menu of a locked page hides Duplicate and Save as template | impl | impl | impl | impl | gap | same |
| 26 | Locked pages › An unlocked page's menu still has Duplicate and Save as template | impl | impl | impl | impl | impl | control case (not smoke) |
| 27 | Ink › A stroke stays after saving and reopening the page | impl | impl | impl | impl | pending | web: ink flag; iPad: draw with finger; Android emulator source has no ink |
| 28 | Ink › Strokes do not undo themselves while the page sits idle | impl | impl | impl | impl | pending | fix/ink-self-undo (3de08b0c) |
| 29 | Import › Import PDF from the page menu makes a page with the printout | impl | impl | impl | impl | impl | Windows draws printouts only when printing (PARITY §17 **B**): count via `bdd-page-state` |
| 30 | Layout › The sidebar width follows a drag and is kept after a restart | impl | impl | impl | impl | n/a | Windows: resizer id + state dir (offline settings are in memory today) |
| 31 | Layout › The page list width follows a drag and is kept after a restart | impl | impl | impl | pending | n/a | iPad: no pages panel below a 1200 pt window (simulator landscape is 1180 pt) |
| 32 | Images › A click in the space beside an image starts a new text box there | impl | impl | pending | impl | n/a | docs/design/images.md phase A; Mac: driver clicks in boxes; phones stack boxes |
| 33 | Images › Float an image on the page, then put it back in the text | pending | pending | pending | pending | n/a | docs/design/images.md phase B (rewrite/images-b) |
| 34 | Images › Dragging an image out onto the canvas floats it, and one undo puts it back | pending | pending | pending | pending | n/a | docs/design/images.md phase B (rewrite/images-b) |
| 35 | Images › A text box started beside an image begins where the click was | pending | pending | pending | impl | n/a | Mac regression 717c723a; web/Windows: step `edit.box_at_click` not in their drivers yet |
| 36 | Images › An image dragged into the blank space beside the text floats there | pending | pending | pending | impl | n/a | Mac regression 8e90a6e7; web/Windows: step `image.drag_beside_text` not in their drivers yet |

**BDD app-bug round (2026-12-13, branch casa/47bdd5ca-fix-app-bugs-found-by-bd, merged into rewrite/native; web PR #319 on main):** web scenario 13 fixed (a click beside an image puts the caret after it; bdd.yml run 49189098125, web all green). Android: 3, 16, 22, 23 fixed and 15 un-pended (the app was right; the driver's caret-line step judged a lagging readout and pressed End+Right twice; the readout's `trace=` field, BDD mode only, shows caret keys, IME calls and caret moves); run 49195746252: Android 18 passed / 0 failed / 2 pending / 2 known gap / 9 n/a. Windows: 16 fixed (the in-place title field's GotFocus bubbled to its box, which took the text services back); run 49192731190: 30 passed / 1 failed, the failure being scenario 12 (Image button with no box being edited: no new box appears), which fails the same way on rewrite/native without these changes (run 49195751250), so it is not caused by this round and is still open.

**Verified by dispatch (bdd.yml run 49177420108, 2026-12-13, all platforms, web main 55aa5df, native 8335418): green. web 29 passed / 2 pending; Windows 30 / 1 pending; iPad 23 / 8 pending; Mac 9 / 22 pending; Android 13 / 7 pending / 2 known gap / 9 n/a; 0 failed anywhere.** Web found an app bug: a click just right of an image selects it and typing replaces it (scenario 13, `@pending-web`).

**Current results (bdd.yml runs 49137238225 and 49140497770, 2026-12-13, native branch with rewrite/native merged): Windows 30 passed / 0 failed / 1 pending; iPad 23 passed / 0 failed / 8 pending; Mac 9 passed / 0 failed / 22 pending; Android (run 49140497770) 13 passed / 7 pending / 2 known gap / 9 n/a (the blank-line Backspace scenario is now pending: the arrow keys skip the empty paragraph on Android and iPad, possibly the shared core).** Every pending scenario carries its reason in the feature file (`@pending-<platform>` + description). The Windows focus problem (the window's root scroll viewer took the keyboard ~10 ms after a click into a box on the hosted runner) is fixed: a box's own release is handled, and in BDD mode a pointer focus move onto the root scroll viewer is cancelled. Found and fixed on Windows by the run: a click on a task title never showed the title field (the box's lines weren't laid out again), and tasks made by the Task button showed as "deleted" in the BDD source. Still pending on Windows: typing into the task title field after that click (scenario 16).

Apple driver, first CI result (bdd.yml run 49055872016, 2026-12-13; details in docs/rewrite/status/apple.md): **iPad 22 passed / 6 failed / 3 pending, Mac 9 passed / 20 failed / 2 pending.** The failures are driver gaps (Mac: clicks into text boxes, buttons in the title-bar area, resizer values; iPad: menu item lookup, rename field, caret readout in task titles, PDF printout insert, scroll mark) and are now tagged `@pending-mac` / `@pending-ipad` with their reason in the scenario description; The mac/ipad columns above are the plan; the feature files carry the current tags. Row 22 was a scenario error, not an Apple bug: the web also deletes read notifications.

## 15. Rollout

Before 2.0. Each phase is its own branch off `rewrite/native` (web parts off `main`), merged by the manager as usual.

1. **Phase 0 (this commit):** the design, `features/`, `vocabulary.json`, fixtures.
2. **Phase 1, kit (1 engineer, ~1 day):** `scripts/bdd/gen.mjs`, `lint.mjs`, `summary.mjs`, `xcresult-junit.mjs` with their own small node tests (`tests/bdd-kit.test.ts`); the BDD lint in `licences.yml`; `bdd.yml` with all four platform jobs generating tests and running them against registries that only contain `app.signed_in_sample`. Expected result: every scenario pending, summary green. This proves the plumbing before any driver work.
3. **Phase 2, drivers (4 engineers in parallel, one per platform):** sample-data loader and hooks (section 6), the ids (section 7), then steps in this order: smoke → tasks → editor → ribbon → notifications → locked → import → layout → ink. Each driver PR runs `bdd.yml` for its platform by hand, and the run link goes in the PR. Mac: the `NotiveloMacBddTests` target first.
4. **Phase 3, policy and gates (1 engineer, with docs/ci/test-policy.md):** the slow suites are already dispatch/release only (section 13; TestFlight not gated). Add `bdd` next to `e2e` in `release.yml` (main; `promote` needs both) and next to `checks` in `apple-release.yml` (store releases; `build` needs both), and `bdd` to `windows-store`'s needs. Devon's OK is needed for the `main` change, as for any merge to main.
5. **Phase 4, before 2.0:** every scenario in section 14 is passing or carries a pending/known-gap tag with a reason. Then the regression rule below applies to every bug Devon reports.

## 16. Adding a scenario for a new regression

When Devon reports a bug (or a fix lands for one):

1. Pick the area file in `features/` (or make a new one, one per area). Write the scenario as Devon would describe the expected behaviour, in steps from section 5. Put the regression in the description: what broke, where, and the fix commit or branch.
2. If no phrase fits, add one step to `vocabulary.json` and section 5 (one commit). Prefer reusing steps.
3. If the scenario needs data the sample doesn't have, **add** to `sample-data.json` (a new page or task). Don't change existing items.
4. Tag `@smoke` if it guards something a release must never lose. Tag platforms where the scenario applies, `@pending-<p>` where it can't be automated yet (with the reason), and `@known-gap-<p>` with the PARITY row where the feature isn't built.
5. Run `node scripts/bdd/lint.mjs` (seconds; no app).
6. Implement new step ids in the drivers of the platforms that have the fix. Run `bdd.yml` by hand for those platforms (Actions → BDD → Run workflow; `platforms`, `suite: all`), and put the run link in the fix PR or status file.
7. The fix and its scenario land together where possible. A scenario that fails on a platform where the bug isn't fixed yet gets `@known-gap-<p>` (if listed in PARITY) or the fix is scheduled. Release gates won't let it through either way.

## 17. Open points for Devon

1. **Commit tags.** Decided (Devon, 2026-12-12): `[checks]` / `[looks]` / `[uitests]` are removed; slow suites and BDD are dispatch only, or run by the release gates. `[testflight]` is build + upload only and never runs or waits for tests.
2. **Release time.** Gating `release.yml` on the full set adds about 40 min (the Apple job is the longest; one Apple run at a time). The alternative is gating on `@smoke` only and running the rest in parallel with `promote` as report-only. The design uses the full set, as the policy says.
3. **Android tablet.** The emulator is a phone, so the ribbon and resize scenarios don't run on Android. A tablet AVD would add about 10 min and a second cached AVD.
4. **Mac UI automation.** Closed: the Mac BDD scenarios run on the self-hosted Mac (`notivelo-mac`, `xcode-26`). If it can't grant Accessibility to the test runner, the Mac column is "setup failed".
