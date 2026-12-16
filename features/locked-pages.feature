@web @windows @mac @ipad @android
Feature: Locked pages
  A locked page shows a lock screen until unlocked, and its page menu has no Duplicate
  and no Save as template (they would copy the content out of the lock).

  Background:
    Given I am signed in with sample data
    And I open the section "Private"

  @smoke @known-gap-android
  Scenario: A locked page opens on its lock screen
    Known gap android: PARITY.md §11 "Lock / unlock a private page" (opening a locked page is not built on Android).
    When I open the page "Locked page"
    Then the page is locked
    When I unlock the page with the sample locked-notes password
    Then the page contains the text "Secret plans"

  @smoke @known-gap-android @pending-mac
  Scenario: The page menu of a locked page hides Duplicate and Save as template
    Known gap android: PARITY.md §11 "Lock / unlock a private page" (opening a locked page is not built on Android).
    Pending on Mac (driver, run 49055872016): XCUITest reports the page options button not hittable (title bar area).
    When I open the page "Locked page"
    And I unlock the page with the sample locked-notes password
    And I open the page menu
    Then the open menu has "Lock now"
    And the open menu does not have "Duplicate"
    And the open menu does not have "Save as template…"

  @pending-mac
  Scenario: An unlocked page's menu still has Duplicate and Save as template
    The control for the scenario above, so a menu that lost both everywhere is caught.
    Pending on Mac (driver, run 49055872016): XCUITest reports the page options button not hittable (title bar area).
    When I open the page "Welcome"
    And I open the page menu
    Then the open menu has "Duplicate"
    And the open menu has "Save as template…"
