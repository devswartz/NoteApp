@web @windows @mac @ipad
Feature: Ribbon buttons on the wide layout
  Each Notes ribbon button acts on the line with the caret (or, for Image, on the page)
  with one click. Regression source: Mac ribbon buttons that did nothing (TestFlight
  1.99.279+, fixed in fix/mac-insert-image and earlier rounds). Android and phones have
  no ribbon on purpose (PARITY.md §2, OneNote-style ribbon, ✗ on phones), so these
  scenarios are not tagged @android.

  Background:
    Given I am signed in with sample data
    And I open the page "Ribbon page"

  @smoke @pending-mac
  Scenario: The Task button makes the current line a task
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    When I click at the end of the text "First line"
    And I click the "Task" ribbon button
    Then the page shows a task "First line"
    And the page has 1 task

  @smoke @pending-mac @pending-ipad
  Scenario: The Task menu opens with its task commands
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    Pending on iPad (driver, run 49055872016): choosing Make task in the menu does not reach the item yet (menu row lookup).
    When I click at the end of the text "First line"
    And I click the "Task menu" ribbon button
    Then the open menu has "Make task"
    And the open menu has "Plain checkbox"
    When I choose "Make task" in the open menu
    Then the page shows a task "First line"

  @smoke @pending-mac
  Scenario: The Bullets button makes the current line a bullet item
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    When I click at the end of the text "Second line"
    And I click the "Bullets" ribbon button
    Then the page has 1 bullet item
    And line 2 of the box containing "First line" reads "Second line"

  @smoke @pending-mac
  Scenario: The Numbering button makes the current line a numbered item
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    When I click at the end of the text "Second line"
    And I click the "Numbering" ribbon button
    Then the page has 1 numbered item
    And line 2 of the box containing "First line" reads "Second line"

  @smoke @pending-mac
  Scenario: The Table button inserts a table at the caret
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    When I click at the end of the text "Second line"
    And I click the "Table" ribbon button
    Then the page has 1 table
    And the page contains the text "Second line"

  @smoke @pending-mac
  Scenario: The Image button inserts a picture into the box being edited
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    Given the file picker will return "sample.png"
    When I click at the end of the text "Second line"
    And I click the "Image" ribbon button
    Then the page has 1 image
    And the page has 1 text box

  @smoke @pending-web @pending-windows
  Scenario: The Image button inserts a picture when no box is being edited
    Mac regression: Insert image did nothing without a box in edit mode (fixed 2a1d7e32,
    "works with no box being edited"). Pending on web until the web behaviour is
    checked on main (its ribbon says "Click in a page to format" without an editor).
    Pending on Windows until the port of 2a1d7e32 (branch rewrite/windows-picture-newbox, 48579515) is in
    rewrite/native: today the ribbon's Picture is disabled until a box is being edited.
    Given the file picker will return "sample.png"
    When I take the caret out of the text boxes
    Then no text box has the caret
    When I click the "Image" ribbon button
    Then the page has 1 image
