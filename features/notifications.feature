@web @windows @mac @ipad @android
Feature: Notifications inbox
  Read notifications can be cleared and single ones dismissed (web v1.5.67). The sample
  data has two unread notifications and one read one.

  Background:
    Given I am signed in with sample data

  @smoke
  Scenario: Mark all read clears the unread count
    Then the notifications bell shows 2 unread
    When I open the notifications
    And I mark all notifications read
    Then the notifications bell shows no unread count

  @smoke @pending-android @pending-mac @pending-ipad
  Scenario: Clear read hides read notifications until Show read
    Android has the string but no Clear read control yet (no inbox-clear-read tag).
    Bug (Mac, iPad): Clear read removes the read notifications from the list (InboxModel.clearRead), so Show read has
    nothing to bring back; the web hides them until Show read. Found by the Apple BDD driver.
    When I open the notifications
    And I clear the read notifications
    Then the notifications list does not show "Chen Wei replied on Welcome"
    And the notifications list shows "Ana Lima mentioned you on Task page"
    When I show the read notifications
    Then the notifications list shows "Chen Wei replied on Welcome"

  @smoke @pending-android
  Scenario: Dismiss one notification
    Android rows swipe to mark read; a Dismiss button is not there yet.
    When I open the notifications
    And I dismiss the notification "Ben Okafor assigned you Draft release notes"
    Then the notifications list does not show "Ben Okafor assigned you Draft release notes"
    And the notifications list shows "Ana Lima mentioned you on Task page"
    And the notifications bell shows 1 unread
