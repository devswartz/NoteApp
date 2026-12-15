@web @windows @mac @ipad @android
Feature: Tasks on a page
  Regressions: clicking a task's text needed two clicks before the caret was there;
  ticking a task scrolled the page; a task ticked on mouse-down instead of on the click;
  the page Tasks badge counted every open task in the workspace instead of this page's
  (fixed ca18b7bb on Apple).

  Background:
    Given I am signed in with sample data

  @smoke @pending-mac @pending-ipad @pending-android @pending-windows
  Scenario: One click on a task's text puts the caret there
    Pending on Windows (run 49132335762): one click now opens the title field with the caret at the end (fixed: the field
    never showed), but the keys typed next do not reach the field in CI (the box also draws a caret on its first line);
    who takes the keyboard after the click is not found yet.
    Pending on Mac (driver, run 49055872016): the readout does not see the caret in a task title yet.
    Pending on iPad (driver, run 49055872016): the readout does not see the caret in a task title yet.
    Bug (Android, found by the BDD driver 2026-12-13): the first tap on a task's title in a box that is not being edited
    selects the whole task line instead of putting the caret in the title (edit/BoxEditor.kt's first tap calls placeCaretAt,
    not BoxTextView.taskTapAt as later taps do), so the caret needs a second tap. Pending until fixed.
    Given I open the page "Task page"
    When I click once at the end of the title of task "Review the launch checklist"
    Then the caret is at the end of the title of task "Review the launch checklist"
    When I type " now"
    Then the page shows a task "Review the launch checklist now"

  @smoke @pending-mac @pending-ipad
  Scenario: Ticking a task does not scroll the page
    Pending on Mac (driver, run 49055872016): the page scroll view is not found by its id on the Mac yet.
    Pending on iPad (driver, run 49055872016): the scroll mark reads the wrong box (the old document's default fragment) yet.
    Given I open the page "Long task page"
    And I scroll until task "Task far down" is in view
    And I note the page scroll position
    When I click the checkbox of task "Task far down"
    Then task "Task far down" is done
    And the page scroll position is unchanged

  @smoke @pending-mac @pending-ipad
  Scenario: A task ticks when the click is released, not when the button goes down
    XCUITest has no "press, inspect, then release" on Mac or iPad, so Apple covers this
    in a unit test of the tick gesture instead (pending, not a gap in the app).
    Given I open the page "Task page"
    When I press the mouse button on the checkbox of task "Review the launch checklist"
    Then task "Review the launch checklist" is not done
    When I release the mouse button
    Then task "Review the launch checklist" is done

  @smoke
  Scenario: The page Tasks badge counts only this page's open tasks
    The workspace has 5 open tasks; 2 of them are on Task page, where a third one is done.
    Given I open the page "Task page"
    Then the page tasks badge shows 2
    When I open the page "Other tasks"
    Then the page tasks badge shows 1
    When I open the page "Welcome"
    Then the page tasks badge shows no count

  @smoke @pending-mac
  Scenario: Ticking a task lowers the page Tasks badge
    Pending on Mac (driver, run 49055872016): the click on a task's checkbox (equal-height line estimate) misses it on the Mac.
    Given I open the page "Task page"
    Then the page tasks badge shows 2
    When I click the checkbox of task "Draft release notes"
    Then task "Draft release notes" is done
    And the page tasks badge shows 1

  @web
  Scenario: A task group folds and opens from its heading and keeps that after a restart
    Regression: in the Tasks view the groups could not be folded (the web only folded under Group by Workspace & page);
    the Mac app folds every group from its heading's chevron. Web only: the Mac keeps the folded state for the visit only.
    Given I open the Tasks view "My Tasks" grouped by "Page"
    Then the task group "Task page" is open
    And the task group "Task page" shows the task "Review the launch checklist"
    When I click the heading of the task group "Task page"
    Then the task group "Task page" is folded
    And the task group "Task page" does not show the task "Review the launch checklist"
    And the task group "Task page" counts 2 tasks
    When I restart the app
    And I open the Tasks view "My Tasks" grouped by "Page"
    Then the task group "Task page" is folded
    When I click the chevron of the task group "Task page"
    Then the task group "Task page" is open
    And the task group "Task page" shows the task "Review the launch checklist"
