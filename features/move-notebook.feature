Feature: Move a notebook to another workspace
  The notebook menu's "Move to workspace…" moves a notebook, with its sections, pages, attachments and tasks, into
  another workspace where the user can add notebooks. Before anything moves, a confirm step says what the move changes
  (people who lose access, tasks unassigned, tags removed).

  @web @mac @ipad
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

  @web
  Scenario: Drag a notebook onto another workspace in the notebook switcher
    Dragging is the mouse path to "Move to workspace…" (keyboard and touch keep the menu item). The drop shows the same
    confirm step and moves nothing until it is confirmed.
    Given I am signed in with sample data
    And I also have the workspace "Side projects"
    When I drag the notebook "Sample notebook" over the workspace "Side projects" in the notebook switcher
    Then the workspace "Side projects" shows as a drop target
    When I release the mouse button
    Then the move confirmation says "Everyone who can open it now still can."
    When I confirm the move
    Then the notebook "Sample notebook" is in the workspace "Side projects"

  @web
  Scenario: Dropping a notebook on its own workspace does nothing
    Given I am signed in with sample data
    And I also have the workspace "Side projects"
    When I drag the notebook "Sample notebook" over the workspace "Sample Team" in the notebook switcher
    Then the workspace "Sample Team" does not show as a drop target
    When I release the mouse button
    Then no move confirmation is showing

  @web
  Scenario: Escape cancels a notebook drag
    Given I am signed in with sample data
    And I also have the workspace "Side projects"
    When I drag the notebook "Sample notebook" over the workspace "Side projects" in the notebook switcher
    And I press "Escape"
    Then the workspace "Side projects" does not show as a drop target
    When I release the mouse button
    Then no move confirmation is showing
