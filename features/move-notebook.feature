@web @mac @ipad
Feature: Move a notebook to another workspace
  The notebook menu's "Move to workspace…" moves a notebook, with its sections, pages, attachments and tasks, into
  another workspace where the user can add notebooks. Before anything moves, a confirm step says what the move changes
  (people who lose access, tasks unassigned, tags removed).

  Scenario: Move the sample notebook into another of my workspaces
    Given I am signed in with sample data
    And I also have the workspace "Side projects"
    When I open the notebook menu
    And I choose "Move to workspace…" in the open menu
    And I pick the workspace "Side projects" to move to
    Then the move confirmation says "Everyone who can open it now still can."
    When I confirm the move
    Then the notebook "Sample notebook" is in the workspace "Side projects"
    When I open the page "Welcome"
    Then the page contains the text "Welcome to the sample notebook"
