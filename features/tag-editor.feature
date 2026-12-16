@web
Feature: Tag editor in Settings
  Settings > Workspaces > Tags lists the workspace's tags with their task counts. A tag can be added without a task,
  renamed in place (a name already in use is refused), and deleted; the delete confirmation says how many tasks lose it.
  Web only for now: the native settings screens follow (docs/design/tag-editor.md, "Native parity").

  Background:
    Given I am signed in with sample data
    And I have a tag "Waiting" on 2 tasks
    And I have a tag "Someday" on 1 task
    And I open the tag editor

  @smoke
  Scenario: The list shows each tag with how many tasks have it
    Then the tag list shows "Waiting"
    And the tag "Waiting" is on 2 tasks
    And the tag "Someday" is on 1 task

  @smoke
  Scenario: A new tag needs no task
    When I add the tag "Errands"
    Then the tag list shows "Errands"
    And the tag "Errands" is on 0 tasks

  @smoke
  Scenario: A tag can be renamed in place, but not to a name already in use
    When I rename the tag "Someday" to "waiting"
    Then the tag editor says "already exists"
    And the tag list shows "Someday"

  @smoke
  Scenario: Renaming to a free name
    When I rename the tag "Someday" to "Later"
    Then the tag list shows "Later"
    And the tag list does not show "Someday"
    And the tag "Later" is on 1 task

  @smoke
  Scenario: Deleting a tag says how many tasks lose it and takes it off them
    When I delete the tag "Waiting"
    Then the tag delete confirmation says "2 tasks lose this tag"
    When I confirm the tag delete
    Then the tag list does not show "Waiting"
    And the tag list shows "Someday"
