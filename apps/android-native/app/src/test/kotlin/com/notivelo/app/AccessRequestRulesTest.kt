package com.notivelo.app

import com.notivelo.app.ui.notifications.InboxRules
import com.notivelo.app.ui.notifications.InboxTarget
import com.notivelo.app.ui.share.AccessRequestRules
import com.notivelo.core.AccessRequest
import com.notivelo.core.AccessRequestStatus
import com.notivelo.core.GrantRole
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Request access" to a notebook (parity gap #52): the dialogs' small rules and where its notifications lead. */
class AccessRequestRulesTest {
    private fun request(status: AccessRequestStatus = AccessRequestStatus.PENDING, canDecide: Boolean = false, mine: Boolean = false) = AccessRequest(
        id = "r1", notebookId = "nb1", notebookName = "Plans", notebookColor = null, workspaceId = "w1", workspaceName = "Home",
        requesterId = "u2", requesterName = "Ann Lee", requesterEmail = null, role = GrantRole.EDIT, message = "", status = status,
        decidedByName = null, createdAt = "2026-12-01T10:00:00Z", decidedAt = null, canDecide = canDecide, mine = mine, deduped = false,
    )

    @Test
    fun askingOffersViewEditOrEitherWithEditFirst() {
        assertEquals(listOf("View", "Edit", "Either"), AccessRequestRules.ASK_ROLES)
        assertEquals(GrantRole.EDIT, AccessRequestRules.askRole(AccessRequestRules.ASK_DEFAULT))
        assertEquals(GrantRole.VIEW, AccessRequestRules.askRole(0))
        assertNull(AccessRequestRules.askRole(2))
    }

    @Test
    fun decidingStartsOnTheRoleAskedFor() {
        assertEquals(listOf("View", "Edit", "Manage"), AccessRequestRules.DECIDE_ROLES)
        assertEquals(0, AccessRequestRules.decideIndex(null))
        assertEquals(0, AccessRequestRules.decideIndex(GrantRole.VIEW))
        assertEquals(1, AccessRequestRules.decideIndex(GrantRole.EDIT))
        assertEquals(GrantRole.VIEW, AccessRequestRules.decideRole(0))
        assertEquals(GrantRole.EDIT, AccessRequestRules.decideRole(1))
        assertEquals(GrantRole.MANAGE, AccessRequestRules.decideRole(2))
    }

    @Test
    fun onlyAPendingRequestOffersAnything() {
        assertEquals(AccessRequestRules.Actions.Decide, AccessRequestRules.actions(request(canDecide = true)))
        assertEquals(AccessRequestRules.Actions.Withdraw, AccessRequestRules.actions(request(mine = true)))
        assertEquals(AccessRequestRules.Actions.None, AccessRequestRules.actions(request()))
        assertEquals(AccessRequestRules.Actions.None, AccessRequestRules.actions(request(AccessRequestStatus.APPROVED, canDecide = true)))
        assertEquals(AccessRequestRules.Actions.None, AccessRequestRules.actions(request(AccessRequestStatus.DECLINED, mine = true)))
    }

    @Test
    fun theMessageIsTrimmedAndCapped() {
        assertEquals("please", AccessRequestRules.message("  please \n"))
        assertEquals(500, AccessRequestRules.message("x".repeat(600)).length)
    }

    @Test
    fun aRequestLinkGivesItsId() {
        assertEquals("r1", AccessRequestRules.requestId("access_request", "/w/w1/requests/r1"))
        assertEquals("r1", AccessRequestRules.requestId("access_request", "/w/w1/requests/r1?x=1"))
        // an approval links to the notebook; other kinds never open a request
        assertNull(AccessRequestRules.requestId("access_request", "/w/w1/notes?nb=nb1"))
        assertNull(AccessRequestRules.requestId("access_request", "/w/w1/requests/"))
        assertNull(AccessRequestRules.requestId("access_request", "/w/w1/requests/r1/more"))
        assertNull(AccessRequestRules.requestId("access_request", null))
        assertNull(AccessRequestRules.requestId("mention", "/w/w1/requests/r1"))
    }

    @Test
    fun anAccessRequestNotificationOpensTheRequest() {
        val asked = notification("n1").copy(kind = "access_request", link = "/w/w1/requests/r1")
        val target = InboxRules.target(asked)
        assertTrue(target is InboxTarget.Request)
        assertEquals("r1", (target as InboxTarget.Request).id)
        // approved: no request to open, it only marks as read
        assertTrue(InboxRules.target(notification("n2").copy(kind = "access_request", link = "/w/w1/notes?nb=nb1")) is InboxTarget.None)
        assertTrue(InboxRules.target(notification("n3", page = "p1")) is InboxTarget.Page)
    }
}
