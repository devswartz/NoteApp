package com.notivelo.app.edit

import com.notivelo.core.ViewLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SpellingTest {
    private fun line(offset: Int, len: Int, kind: String = "paragraph", isText: Boolean = true, containers: List<String> = emptyList()) = ViewLine(
        offset = offset.toUInt(), len = len.toUInt(), pos = 0u, isText = isText, kind = kind, level = 0.toUByte(), containers = containers,
        marker = null, checked = null, taskId = null, runs = emptyList(), atoms = emptyList(), attrsJson = null,
    )

    @Test fun chunksAreTheProseLinesWithViewOffsets() {
        val text = "Teh plan\n￼\nlet x = 1\nsee you\n  "
        val lines = listOf(
            line(0, 8),
            line(9, 1, kind = "horizontalRule", isText = false),
            line(11, 9, kind = "codeBlock"),
            line(21, 7),
            line(29, 2),
        )
        assertEquals(listOf(Spelling.Chunk(0, "Teh plan"), Spelling.Chunk(21, "see you")), Spelling.chunks(text, lines))
    }

    @Test fun issuesMapBackAndSkipNumbersAndAddresses() {
        val c = Spelling.Chunk(21, "Teh 2nd a@b.c recieve")
        assertEquals(SpellIssue(21, 24, listOf("The", "Tea")), Spelling.issue(c, 0, 3, listOf("The", "Teh", "Tea", "The", "")))
        assertNull(Spelling.issue(c, 4, 3, listOf("2nd")))
        assertNull(Spelling.issue(c, 8, 5, emptyList()))
        assertEquals(SpellIssue(35, 42, listOf("receive")), Spelling.issue(c, 14, 7, listOf("receive")))
        assertNull(Spelling.issue(c, 18, 9, emptyList()))
    }

    @Test fun theWordBeingTypedIsNotMarked() {
        val issues = listOf(SpellIssue(0, 3, emptyList()), SpellIssue(10, 14, emptyList()))
        assertEquals(issues[1], Spelling.at(issues, 14))
        assertNull(Spelling.at(issues, 6))
        assertEquals(listOf(issues[1]), Spelling.visible(issues, 3, true))
        assertEquals(issues, Spelling.visible(issues, 3, false))
    }
}
