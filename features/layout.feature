@web @windows @mac @ipad
Feature: Resizing the sidebar and the page list
  Dragging a panel edge changes its width, and the width is kept after a restart.
  The Android emulator runs a phone, which has no side panels, so this is not tagged @android.

  Background:
    Given I am signed in with sample data

  @smoke @pending-mac
  Scenario: The sidebar width follows a drag and is kept after a restart
    Pending on Mac (driver, run 49055872016): the resizer's accessibility value (its width) is empty on the Mac.
    Given I note the width of the "sidebar"
    When I drag the "sidebar" resizer by 80 pixels
    Then the "sidebar" is 80 pixels wider than noted
    When I note the width of the "sidebar"
    And I restart the app
    Then the width of the "sidebar" is as noted

  @smoke @pending-ipad @pending-mac
  Scenario: The page list width follows a drag and is kept after a restart
    Pending on iPad: the separate pages panel shows from a 1200 pt wide window (web FOLD_QUERY); the iPad simulator in
    landscape is 1180 pt, so the pages fold into the tree and there is no page list edge to drag.
    Pending on Mac (driver, run 49055872016): the resizer's accessibility value (its width) is empty on the Mac.
    Given I note the width of the "pages panel"
    When I drag the "pages panel" resizer by 60 pixels
    Then the "pages panel" is 60 pixels wider than noted
    When I note the width of the "pages panel"
    And I restart the app
    Then the width of the "pages panel" is as noted

@web
Feature: Moving several pages at once
  Ctrl-click (Cmd-click on Mac) selects more than one page in the page list; dragging one of them drags them all.

  Background:
    Given I am signed in with sample data
    And I open the section "Work"

  Scenario: Select three pages and drag them into another section together
    When I open the page "Welcome"
    And I add the page "Ribbon page" to the selection
    And I add the page "Task page" to the selection
    Then 3 pages are selected in the page list
    When I drag the selected pages onto the section "Projects"
    Then the page list does not have a page "Welcome"
    And the page list does not have a page "Ribbon page"
    And the page list does not have a page "Task page"
    And the page list has a page "Other tasks"
    When I open the section "Projects"
    Then the page list has a page "Welcome"
    And the page list has a page "Ribbon page"
    And the page list has a page "Task page"
    And the page list has a page "Meeting notes"
