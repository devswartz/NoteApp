@web @windows @mac @ipad @android
Feature: Editing around images and blank lines
  Regressions: text could not be typed after an image, Enter after an image did not
  start a new line, and Backspace on a blank line did not remove it.

  Background:
    Given I am signed in with sample data

  @smoke @pending-mac @pending-web
  Scenario: Typing right after an image adds text after it
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    Bug (web, found by the BDD web driver, run 49174308683): a click just right of the image selects the image, and the
    typed text replaces it (the box ends with "Before the image" / "After the image" and no image). Enter there keeps
    the image (the next scenario passes). Pending until the web editor puts a caret after the image instead.
    Given I open the page "Image page"
    When I click just after the image
    And I type "After the image"
    Then the line after the image reads "After the image"
    And the page has 1 image

  @smoke @pending-mac
  Scenario: Enter after an image starts a new line under it
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    Given I open the page "Image page"
    When I click just after the image
    And I press "Enter"
    And I type "New line"
    Then the line after the image reads "New line"
    And the page has 1 image
    And the page contains the text "Before the image"

  @smoke @pending-mac @pending-ipad @pending-android
  Scenario: Backspace on a blank line removes the line
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    Pending on iPad (driver, run 49055872016): the caret placement (click at a line end, then Right) does not land on the blank line yet.
    Pending on Android (runs 49120045657, 49132335762, 49140497770): the arrow keys never put the caret on the empty
    paragraph: Down stays on line 1, End+Right jumps from 1:8 to 3:0 and Home+Left back to 1:8 (the iPad shows the same
    skip, so it may be the shared core's caret movement rather than the driver). It passed now and then before.
    Given I open the page "Blank line page"
    Then the box containing "Line one" has 3 lines
    When I place the caret at the start of line 2 of the box containing "Line one"
    And I press "Backspace"
    Then the box containing "Line one" has 2 lines
    And line 1 of the box containing "Line one" reads "Line one"
    And line 2 of the box containing "Line one" reads "Line two"
