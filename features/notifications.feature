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

  @smoke
  Scenario: Clear read removes read notifications
    Clear read deletes the read notifications for good, as the web does (POST /api/notifications/clear-read); unread ones stay.
    When I open the notifications
    And I show the read notifications
    Then the notifications list shows "Chen Wei replied on Welcome"
    When I clear the read notifications
    Then the notifications list does not show "Chen Wei replied on Welcome"
    And the notifications list shows "Ana Lima mentioned you on Task page"
    And the notifications bell shows 2 unread

  @smoke @pending-mac
  Scenario: Dismiss one notification
    Pending on Mac (driver, run 51788947488): the hover-only Dismiss button does not show to the driver after it hovers over the row (the wait for it times out).
    When I open the notifications
    And I dismiss the notification "Ben Okafor assigned you Draft release notes"
    Then the notifications list does not show "Ben Okafor assigned you Draft release notes"
    And the notifications list shows "Ana Lima mentioned you on Task page"
    And the notifications bell shows 1 unread
