package com.notivelo.app.ui.page

import com.notivelo.core.TaskTag
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The tag pills of a task line on a page: the first three of the task's tags, then "+N" (the core's `task_line_tags` cases). */
class LineTagRulesTest {
    private val tags = listOf("a" to "Waiting", "b" to "Home", "c" to "Errand", "d" to "Phone", "e" to "Later").map { TaskTag(it.first, it.second, "#22c55e") }

    @Test fun upToThreeTagsAreShownWithNoRest() {
        val r = LineTagRules.plain(listOf("a", "b", "c"), tags)
        assertEquals(listOf("Waiting", "Home", "Errand"), r.shown.map { it.name })
        assertEquals(0u, r.more)
        assertEquals(listOf("Waiting", "Home", "Errand"), LineTagRules.labels(r))
    }

    @Test fun moreThanThreeBecomeOneRestPill() {
        val r = LineTagRules.plain(listOf("a", "b", "c", "d", "e"), tags)
        assertEquals(3, r.shown.size)
        assertEquals(2u, r.more)
        assertEquals("Waiting, Home, Errand, Phone, Later", r.title)
        assertEquals(listOf("Waiting", "Home", "Errand", "+2"), LineTagRules.labels(r))
    }

    @Test fun thePillsKeepTheTasksOrder() {
        assertEquals(listOf("c", "a"), LineTagRules.plain(listOf("c", "a"), tags).shown.map { it.id })
    }

    @Test fun aTagThatIsGoneIsSkippedAndNotCounted() {
        assertEquals(listOf("a"), LineTagRules.plain(listOf("x", "a"), tags).shown.map { it.id })
        assertEquals(0u, LineTagRules.plain(listOf("x", "a", "b", "c", "y"), tags).more)
        val none = LineTagRules.plain(listOf("x"), tags)
        assertTrue(none.shown.isEmpty())
        assertEquals("", none.title)
    }

    @Test fun aTaskWithNoTagsShowsNothing() {
        // Without the core's library (these tests) the same rule answers.
        val r = LineTagRules.of(emptyList(), tags)
        assertTrue(r.shown.isEmpty())
        assertEquals(0f, LineTagRules.width(r))
        assertEquals(listOf("a", "b"), LineTagRules.of(listOf("a", "b"), tags).shown.map { it.id })
    }

    @Test fun theGroupIsNeverWiderThanItsCap() {
        val long = (1..5).map { TaskTag("t$it", "A very long tag name number $it", "#ef4444") }
        val r = LineTagRules.plain(long.map { it.id }, long)
        assertTrue(LineTagRules.width(r) <= LineTagRules.GROUP_MAX)
        // One short pill: its text and the side padding.
        assertEquals(4 * 6.3f + 12f, LineTagRules.width(LineTagRules.plain(listOf("b"), tags)), 0.01f)
    }
}
