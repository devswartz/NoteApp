@mac @ipad
Feature: Moving several pages at once
  Cmd-click (Ctrl-click) selects more than one page in the page list; dragging one of them drags them all into another
  section, keeping their order. The iPad uses select mode ("Select" on the page list, or "Select pages" in a row's menu)
  and a long-press drag. The web version of this scenario is in layout.feature (PR #337).

  Background:
    Given I am signed in with sample data
    And I open the section "Work"

  @pending-ipad
  Scenario: Select three pages and drag them into another section together
    Pending on iPad: the iPad driver does not drive select mode (the step "I add the page … to the selection" is
    Cmd-click on the Mac only) or the drag of the selection. The Mac runs this scenario.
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

  @pending-ipad
  Scenario: Select mode and a long-press drag move the pages on the iPad
    Pending on iPad: XCUITest cannot drive the touch long-press drag (it needs a held press before the move) reliably across
    the simulator's row menu; select mode itself is covered by the Mac scenario's selection steps.
    When I open the page "Welcome"
    And I add the page "Ribbon page" to the selection
    Then 2 pages are selected in the page list
