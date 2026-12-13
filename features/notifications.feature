@web @windows @mac @ipad @android
Feature: Notifications inbox
  Read notifications can be cleared (removed) and single ones dismissed (web v1.5.67). The sample
  data has two unread notifications and one read one.

  Background:
    Given I am signed in with sample data

  @smoke
  Scenario: Mark all read clears the unread count
    Then the notifications bell shows 2 unread
    When I open the notifications
    And I mark all notifications read
    Then the notifications bell shows no unread count

  @smoke @pending-android
  Scenario: Clear read removes read notifications
    Android has the string but no Clear read control yet (no inbox-clear-read tag).
    Clear read deletes the read notifications for good, as the web does (POST /api/notifications/clear-read); unread ones stay.
    When I open the notifications
    And I show the read notifications
    Then the notifications list shows "Chen Wei replied on Welcome"
    When I clear the read notifications
    Then the notifications list does not show "Chen Wei replied on Welcome"
    And the notifications list shows "Ana Lima mentioned you on Task page"
    And the notifications bell shows 2 unread

  @smoke @pending-android @pending-mac
  Scenario: Dismiss one notification
    Android rows swipe to mark read; a Dismiss button is not there yet.
    Pending on Mac (driver, run 49120045657): the hover-only Dismiss button is clicked before it shows, so the click opens the
    row instead (the popover closes and the other rows are gone); the driver needs to wait for the button after the hover.
    When I open the notifications
    And I dismiss the notification "Ben Okafor assigned you Draft release notes"
    Then the notifications list does not show "Ben Okafor assigned you Draft release notes"
    And the notifications list shows "Ana Lima mentioned you on Task page"
    And the notifications bell shows 1 unread
