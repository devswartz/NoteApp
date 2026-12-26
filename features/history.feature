@windows @mac @ipad @android
Feature: Back and Forward through the places visited
  The toolbar's Back and Forward buttons step through the pages, sections and notebooks this window
  has shown, as in a browser. The web has no such buttons.

  Scenario: Back leaves the page and Forward opens it again
    Guards the Back and Forward buttons (native Back/Forward, 2026-12). Forward is only on after
    Back went somewhere, so the Forward step also proves that Back moved. Which place Back shows
    differs by layout (a phone drills through the section list), so only the way forward is checked.
    Given I am signed in with sample data
    When I open the page "Task page"
    And I go back
    And I go forward
    Then the page "Task page" is open
