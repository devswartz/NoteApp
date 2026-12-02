package com.notivelo.app

import com.notivelo.app.data.Presence
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PresenceTest {
    private fun state(id: String, name: String?, canEdit: Boolean? = null, color: String? = "#10b981") = buildString {
        append("""{"user":{"id":"$id"""")
        if (name != null) append(""","name":"$name"""")
        if (color != null) append(""","color":"$color"""")
        if (canEdit != null) append(""","canEdit":$canEdit""")
        append("}}")
    }

    @Test
    fun othersAreListedByNameWithoutMe() {
        val list = Presence.people(listOf(state("u2", "Zed"), state("me", "Me"), state("u3", "ann")), "me")
        assertEquals(listOf("ann", "Zed"), list.map { it.name })
    }

    @Test
    fun severalDevicesAreOnePerson() {
        val list = Presence.people(listOf(state("u2", "Ann", canEdit = false), state("u2", "Ann", canEdit = true)), "me")
        assertEquals(1, list.size)
        assertEquals(2, list[0].sessions)
        assertTrue(list[0].canEdit)
        assertEquals("editing · 2 devices", Presence.role(list[0]))
    }

    @Test
    fun missingFieldsGetDefaultsAndBrokenStatesAreSkipped() {
        val list = Presence.people(listOf(state("u2", null, color = null), "not json", """{"cursor":{}}""", """{"user":{"name":"x"}}"""), "me")
        assertEquals(1, list.size)
        assertEquals("Someone", list[0].name)
        assertEquals("#888888", list[0].color)
        assertTrue(list[0].canEdit)
        assertEquals("editing", Presence.role(list[0]))
    }

    @Test
    fun viewersAreViewing() {
        assertEquals("viewing", Presence.role(Presence.people(listOf(state("u2", "Ann", canEdit = false)), null)[0]))
    }

    @Test
    fun theStackShowsPlusNWhenFull() {
        val many = (1..6).map { Presence.people(listOf(state("u$it", "P$it")), null)[0] }
        val (shown, extra) = Presence.shown(many, 4)
        assertEquals(3, shown.size)
        assertEquals(3, extra)
        val (all, none) = Presence.shown(many.take(4), 4)
        assertEquals(4, all.size)
        assertEquals(0, none)
        assertEquals("Ann is here", Presence.label(many.take(1).map { it.copy(name = "Ann") }))
        assertEquals("6 people are here", Presence.label(many))
        assertFalse(Presence.pollMillis(0, 0) < Presence.pollMillis(1, 0))
    }
}
