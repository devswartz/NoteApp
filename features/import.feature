@web @windows @mac @ipad @android
Feature: Import a PDF from the page menu
  Import PDF… makes a new page in the section, named after the file, with the PDF as a
  printout (web v1.5.39 and v1.5.42; native in rewrite/port-pdf-find and mac-audit-rest).

  @smoke @pending-mac @pending-ipad
  Scenario: Import PDF from the page menu makes a page with the printout
    Pending on Mac (driver, run 49055872016): XCUITest reports the page options button not hittable (title bar area); the click needs a coordinate tap.
    Pending on iPad (driver, run 49055872016): the page is made and opened, but the printout is not inserted on the offline live page yet.
    Given I am signed in with sample data
    And I open the page "Welcome"
    And the file picker will return "Quarterly report.pdf"
    When I open the page menu
    And I choose "Import PDF…" in the open menu
    Then the page "Quarterly report" is open
    And the page has 1 PDF printout
    And the page list has a page "Quarterly report"
