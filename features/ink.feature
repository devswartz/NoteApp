@web @windows @mac @ipad @android
Feature: Ink
  Strokes drawn on a page stay: they survive saving and reopening, and do not undo
  themselves after a moment (regression fixed in fix/ink-self-undo: iPad three-finger
  undo while drawing, Android stale page reads). The web driver turns the ink flag on.

  Background:
    Given I am signed in with sample data
    And I open the page "Ink page"

  @smoke @pending-android @pending-mac
  Scenario: A stroke stays after saving and reopening the page
    Pending on Android: its offline test source has no ink (PARITY.md §4 Handwriting / ink), until the BDD fixture loads ink there.
    Pending on Mac (driver, run 49055872016): XCUITest reports the Draw ribbon button not hittable (title bar area).
    When I start drawing
    And I draw a stroke across the page
    And I stop drawing
    Then the page has 1 ink stroke
    When the page is saved
    And I open the page "Welcome"
    And I open the page "Ink page"
    Then the page has 1 ink stroke

  @smoke @pending-android @pending-mac
  Scenario: Strokes do not undo themselves while the page sits idle
    Pending on Android: its offline test source has no ink (PARITY.md §4 Handwriting / ink), until the BDD fixture loads ink there.
    Pending on Mac (driver, run 49055872016): XCUITest reports the Draw ribbon button not hittable (title bar area).
    When I start drawing
    And I draw a stroke across the page
    And I draw a stroke across the page
    Then the page has 2 ink strokes
    When the page is saved
    Then the page has 2 ink strokes
    When I stop drawing
    And the page is saved
    Then the page has 2 ink strokes
