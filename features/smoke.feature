@web @windows @mac @ipad @android
Feature: Smoke: open the app and work with pages
  The basic path every release must keep working: the app opens on the sample data,
  the tree opens down to a page, and a page can be made, written in and renamed.

  @smoke
  Scenario: The app opens signed in on the sample data
    Given I am signed in with sample data
    Then the sidebar shows the notebook "Sample notebook"
    And the page "Welcome" is open
    And the page contains the text "Welcome to the sample notebook"

  @smoke
  Scenario: Open a notebook, a section and a page
    Given I am signed in with sample data
    When I open the notebook "Sample notebook"
    And I open the section "Work"
    Then the page list has a page "Task page"
    When I open the page "Task page"
    Then the page "Task page" is open
    And the page shows a task "Review the launch checklist"

  @smoke @pending-android
  Scenario: Create a new page and give it a title
    Bug (Android, found by the BDD driver 2026-12-13): pressing Enter (hardware keyboard) in a new page's title keeps the
    title but closes the page and goes back to the section's page list, so "the page "Fresh page" is open" fails.
    Pending until fixed (cause not tracked down yet: the shell's key shortcuts do not take Enter).
    Given I am signed in with sample data
    And I open the section "Work"
    When I create a new page
    And I set the page title to "Fresh page"
    Then the page "Fresh page" is open
    And the page list has a page "Fresh page"

  @smoke @pending-mac
  Scenario: Typed text stays after leaving and reopening the page
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    Given I am signed in with sample data
    And I open the page "Welcome"
    When I click at the end of the text "Welcome to the sample notebook"
    And I type " and hello"
    And the page is saved
    And I open the page "Task page"
    And I open the page "Welcome"
    Then the page contains the text "Welcome to the sample notebook and hello"

  @smoke @pending-ipad
  Scenario: Rename a page from the page list
    Pending on iPad (driver, run 49055872016): the inline rename field is not found and typed into yet.
    Given I am signed in with sample data
    And I open the section "Work"
    When I rename the page "Other tasks" to "Renamed tasks" in the page list
    Then the page list has a page "Renamed tasks"
    And the page list does not have a page "Other tasks"

  @pending-ipad
  Scenario: A section's page list does not repeat its subsections' pages
    Subsections show once, in the section tree, as in OneNote (Devon 2026-12-14, branch rewrite/sidebar-subsections-once):
    v1.5.27 also listed each subsection's pages in the page list (and on the phone's section screen), which was redundant.
    Pending on iPad: the simulator's 1180 pt landscape window is below the 1200 pt pages-panel width, so the pages fold
    into the section tree, where the subsection and its pages belong.
    Given I am signed in with sample data
    When I open the section "Work"
    Then the page list has a page "Welcome"
    And the page list does not have a page "Meeting notes"
