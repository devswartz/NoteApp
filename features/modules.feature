@web
Feature: Suite modules in the navigation
  Suite modules (Files; Docs, Sheets and Slides once published) show in the sidebar only where the server says
  their back end is there: /api/health lists
  module:<id> (SUITE_MODULES on the server; docs/combined-app/suite-packages.md). The BDD server, like production, sets
  none, so the navigation has only the app's own views. Web only: the native apps have no suite modules yet.

  Scenario: Files is not in the navigation when the server has no Files module
    Given I am signed in with sample data
    Then the navigation shows "Notes"
    And the navigation shows "Tasks"
    And the navigation does not show "Files"
