@web @windows @mac @ipad
Feature: Working around images on the page
  Devon (2026-12-14): "the entire space beside an image is unusable". A picture is a block in
  its box's text, so the blank space to its right belonged to that box and a click there only
  put the caret after the picture. Design: docs/design/images.md (phase A). Phones stack the
  boxes and place nothing by position, so these scenarios are not tagged @android.

  Background:
    Given I am signed in with sample data

  @smoke @pending-mac
  Scenario: A click in the space beside an image starts a new text box there
    Pending on Mac (driver, run 49055872016): clicks in a text box don't give it the caret yet (Mac canvas click path).
    Given I open the page "Image page"
    Then the page has 1 text box
    When I click in the empty space beside the image
    And I type "Beside the image"
    Then the page has 2 text boxes
    And the page has 1 image
    And the box containing "Beside the image" has 1 line

  @pending-windows @pending-mac
  Scenario: Float an image on the page, then put it back in the text
    Phase B (docs/design/images.md): a floating picture is a picture box, a box holding only the picture, drawn without a frame.
    Pending on Windows (driver, run 49319698585): the Windows BDD app runs on the sample data source, whose boxes are separate editor sessions with no core LivePage, so MoveImage and PictureBoxIds aren't there yet (the app over the core has them).
    Pending on Mac (driver, run 49382994020): the Mac driver's clicks and right-clicks on a picture don't reach the canvas's picture path yet (the Float on Page menu item and the drag time out), as for the scenario above.
    Given I open the page "Image page"
    When I float the image on the page
    Then the page has 1 picture box
    And the page has 1 image
    And the page contains the text "Before the image"
    When I put the image back in the text
    Then the page has 0 picture boxes
    And the page has 1 text box
    And the page has 1 image

  @pending-windows @pending-mac @pending-ipad
  Scenario: Dragging an image out onto the canvas floats it, and one undo puts it back
    Pending on iPad (driver, runs 49459338228, 49464233861, 49469013887, 49474552626): after the drag the page has the keyboard (fr=PageScrollView) and canUndo is true, but XCUITest's synthesized Cmd-Z reaches none of the app's handlers (the page's key command, pressesBegan, its undo manager, undo:, the shell's onKeyPress), so the simulator doesn't deliver it to a responder that isn't a text field.
    Pending on Windows (driver, run 49319698585): the Windows BDD app runs on the sample data source, whose boxes are separate editor sessions with no core LivePage, so MoveImage and PictureBoxIds aren't there yet (the app over the core has them).
    Pending on Mac (driver, run 49382994020): the Mac driver's clicks and right-clicks on a picture don't reach the canvas's picture path yet (the Float on Page menu item and the drag time out), as for the scenario above.
    Given I open the page "Image page"
    When I drag the image onto the empty canvas below the boxes
    Then the page has 1 picture box
    And the page has 1 image
    When I press "Mod+Z"
    Then the page has 0 picture boxes
    And the page has 1 text box
    And the page has 1 image
