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
    When I open the section "Work"
    Then the page list does not have a page "Welcome"
    And the page list does not have a page "Ribbon page"
    And the page list does not have a page "Task page"
    And the page list has a page "Other tasks"
    When I open the section "Projects"
    Then the page list has a page "Welcome"
    And the page list has a page "Ribbon page"
    And the page list has a page "Task page"
    And the page list has a page "Meeting notes"
