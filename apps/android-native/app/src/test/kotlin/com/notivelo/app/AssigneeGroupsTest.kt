package com.notivelo.app

import com.notivelo.app.ui.tasks.AssigneeGroups
import com.notivelo.app.ui.tasks.PersonRef
import com.notivelo.core.TaskTeam
import org.junit.Assert.assertEquals
import org.junit.Test

class AssigneeGroupsTest {
    private fun team(id: String, name: String, members: List<String>, parent: String? = null) = TaskTeam(id, name, "#0ea5e9", parent, members)
    private val people = listOf(PersonRef("a", "Ann"), PersonRef("b", "bob"), PersonRef("c", "Cy"), PersonRef("d", "Di"))

    @Test fun teamsNestAndPeopleRepeat() {
        val g = AssigneeGroups.group(
            listOf(team("eng", "Eng", listOf("a")), team("plat", "Platform", listOf("b", "a"), parent = "eng"), team("des", "Design", listOf("c"))),
            people,
        )
        assertEquals(listOf("Design", "Eng", "Platform", "No team"), g.map { it.name })
        assertEquals(listOf(0, 0, 1, 0), g.map { it.depth })
        assertEquals(listOf("a", "b"), g[2].direct)
        assertEquals(listOf("a", "b"), g[1].all) // the team's own people plus its subteam's
        assertEquals(listOf("a"), g[1].direct)
        assertEquals(listOf("d"), g[3].direct)
    }

    @Test fun emptyTeamsAreLeftOut() {
        val g = AssigneeGroups.group(listOf(team("x", "Empty", emptyList())), people)
        assertEquals(1, g.size)
    }

    @Test fun noTeamsMeansNoHeading() {
        val g = AssigneeGroups.group(emptyList(), people)
        assertEquals(1, g.size)
        assertEquals("", g[0].name)
        assertEquals(listOf("a", "b", "c", "d"), g[0].direct) // by name, ignoring case
    }
}
