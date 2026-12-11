package com.notivelo.app.tasks

import com.notivelo.app.ui.tasks.QuickExtras
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A task group's "Add task": the group's person and team, unless the typed line names its own (TaskRow.tsx `InlineAdd`). */
class QuickAddGroupTest {
    private val group = QuickExtras(assignee = "sam", teamId = "staff")

    @Test
    fun theGroupsPersonAndTeamStayWhenTheLineNamesNone() {
        val out = group.lineFirst("Call the printer tomorrow", groupAssignee = true, groupTeam = true)
        assertEquals("sam", out.assignee)
        assertEquals("staff", out.teamId)
    }

    @Test
    fun theLinesOwnPersonAndTeamWin() {
        val out = group.lineFirst("Call @ann +worship", groupAssignee = true, groupTeam = true)
        assertEquals(QuickExtras.ME, out.assignee)
        assertNull(out.teamId)
        // An email-like word is not a mention.
        assertEquals("sam", group.lineFirst("Mail a@b.c", groupAssignee = true, groupTeam = true).assignee)
    }

    @Test
    fun chipsPickedByHandAlwaysWin() {
        val out = group.lineFirst("Call @ann +worship", groupAssignee = false, groupTeam = false)
        assertEquals("sam", out.assignee)
        assertEquals("staff", out.teamId)
    }
}
