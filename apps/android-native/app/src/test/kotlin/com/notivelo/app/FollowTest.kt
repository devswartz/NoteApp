package com.notivelo.app

import com.notivelo.app.data.Follow
import com.notivelo.app.data.PagePerson
import com.notivelo.core.BoxCursor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FollowTest {
    private val ann = PagePerson("u1", "Ann", "#10b981", true, 1)
    private val bo = PagePerson("u2", "Bo", "#ef4444", true, 1)
    private fun caret(user: String, box: String, head: UInt) = BoxCursor(7u, user, "x", "#000000", box, head, head)

    @Test
    fun aSecondPickOfTheSamePersonStops() {
        assertEquals(ann, Follow.toggle(null, ann))
        assertEquals(bo, Follow.toggle(ann, bo))
        assertNull(Follow.toggle(ann, ann))
    }

    @Test
    fun followingEndsWhenThePersonLeaves() {
        assertEquals(ann, Follow.stillHere(ann, listOf(ann, bo)))
        assertNull(Follow.stillHere(ann, listOf(bo)))
        assertNull(Follow.stillHere(null, listOf(bo)))
    }

    @Test
    fun theFollowedCaretIsTheirs() {
        val carets = listOf(caret("u2", "b2", 3u), caret("u1", "b1", 9u))
        assertEquals("b1", Follow.caretOf(ann, carets)?.boxId)
        assertNull(Follow.caretOf(ann, listOf(carets[0])))
        assertNull(Follow.caretOf(null, carets))
        assertEquals("b1:9", Follow.spot(carets[1]))
    }
}
