package com.notivelo.app.tasks

import com.notivelo.app.ui.tasks.NewTagRules
import com.notivelo.app.ui.tasks.TagEditorRules
import com.notivelo.app.ui.tasks.TagEnterDo
import com.notivelo.app.ui.tasks.TagNameFault
import com.notivelo.app.ui.tasks.TagPickRules
import com.notivelo.app.ui.tasks.TaskRowRules
import com.notivelo.core.TaskTag
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The tag picker's rules (docs/design/task-tag-picker.md; the core's `tag_picker.rs` says the same) and Settings > Tags > New tag. */
class TagRulesTest {
    private fun tag(id: String, name: String) = TaskTag(id = id, name = name, color = "#111111")
    private val tags = listOf(tag("a", "Waiting"), tag("b", "launch"), tag("c", "Wait list"))

    @Test
    fun theTypedTextLosesItsHashAndSpacesAndIsCutToFortyCharacters() {
        assertEquals("waiting", TagPickRules.plainQuery("  #waiting  "))
        assertEquals("", TagPickRules.plainQuery(" # "))
        assertEquals(40, TagPickRules.plainQuery("x".repeat(60)).length)
        // The public rules say the same, with or without the core's library.
        assertEquals("waiting", TagPickRules.query("  #waiting  "))
    }

    @Test
    fun theListNarrowsToTheNamesThatHoldTheText() {
        assertEquals(listOf("a", "b", "c"), TagPickRules.plainFilter("", tags).map { it.id })
        assertEquals(listOf("a", "c"), TagPickRules.plainFilter("#WAIT", tags).map { it.id })
        assertTrue(TagPickRules.plainFilter("nothing", tags).isEmpty())
        assertEquals(listOf("a", "c"), TagPickRules.filter("#WAIT", tags).map { it.id })
    }

    @Test
    fun createIsOfferedOnlyForANameNoTagHas() {
        assertEquals("Blocked", TagPickRules.plainCreateName(" #Blocked ", tags))
        // Part of a name is still a new name; the whole name, in any case, is not.
        assertEquals("Wait", TagPickRules.plainCreateName("Wait", tags))
        assertNull(TagPickRules.plainCreateName("waiting", tags))
        assertNull(TagPickRules.plainCreateName("  ", tags))
        assertEquals("Blocked", TagPickRules.createName(" #Blocked ", tags))
    }

    @Test
    fun enterTicksTheTagWithExactlyThatNameOrCreatesIt() {
        assertEquals(TagEnterDo.Nothing, TagPickRules.plainEnter(" ", tags))
        assertEquals(TagEnterDo.Toggle("b"), TagPickRules.plainEnter("#LAUNCH", tags))
        // "wait" is in two names but is neither of them: a new tag.
        assertEquals(TagEnterDo.Create("wait"), TagPickRules.plainEnter("wait", tags))
        assertEquals(TagEnterDo.Toggle("b"), TagPickRules.enter("#LAUNCH", tags))
    }

    @Test
    fun aNewTagInSettingsSaysWhatIsWrongInTheWebsWords() {
        assertNull(NewTagRules.error("", tags))
        assertFalse(NewTagRules.ok("  #  ", tags))
        assertTrue(NewTagRules.ok(" #Blocked ", tags))
        assertEquals("Blocked", NewTagRules.clean(" #Blocked "))
        assertEquals("A tag named “Waiting” already exists.", NewTagRules.error("waiting", tags))
        assertFalse(NewTagRules.ok("waiting", tags))
        assertEquals("Tag names are up to 40 characters.", NewTagRules.error("x".repeat(41), tags))
        assertTrue(NewTagRules.ok("x".repeat(40), tags))
    }

    @Test
    fun theTagEditorSaysWhyANameCannotBeATagsName() {
        // docs/design/tag-editor.md; the core's `tag_editor.rs` cases.
        assertEquals(TagNameFault.Empty, TagEditorRules.plainProblem(" # ", tags, null))
        assertEquals(TagNameFault.TooLong, TagEditorRules.plainProblem("x".repeat(41), tags, null))
        assertNull(TagEditorRules.plainProblem("#" + "x".repeat(40), tags, null))
        assertEquals(TagNameFault.Duplicate, TagEditorRules.plainProblem(" #WAITING ", tags, null))
        // Renaming: the tag's own name (any case) is fine, another tag's is not.
        assertNull(TagEditorRules.plainProblem("waiting", tags, "a"))
        assertEquals(TagNameFault.Duplicate, TagEditorRules.plainProblem("Launch", tags, "a"))
        assertNull(TagEditorRules.plainProblem("Blocked", tags, null))
        // The public rule says the same, with or without the core's library.
        assertEquals(TagNameFault.Duplicate, TagEditorRules.problem(" #WAITING ", tags, null))
        assertNull(TagEditorRules.problem("waiting", tags, "a"))
        // An empty name is not said under the field: the button is just off.
        assertNull(TagEditorRules.shown(TagNameFault.Empty))
        assertNull(TagEditorRules.shown(null))
        assertEquals(TagNameFault.Duplicate, TagEditorRules.shown(TagNameFault.Duplicate))
        assertEquals(TagNameFault.TooLong, TagEditorRules.shown(TagNameFault.TooLong))
    }

    @Test
    fun aNewTagStartsOnTheNextOfTheNineWebColours() {
        assertEquals(listOf("#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6", "#64748b"), TagEditorRules.colours)
        assertEquals("#6366f1", TagEditorRules.nextColour(0))
        assertEquals("#ec4899", TagEditorRules.nextColour(5))
        assertEquals("#0ea5e9", TagEditorRules.nextColour(10))
    }

    @Test
    fun theTaskCountsLeaveOutATagTheServerGaveNoCountFor() {
        val usage = listOf(com.notivelo.core.TagUsage("a", 2u), com.notivelo.core.TagUsage("b", null), com.notivelo.core.TagUsage("c", 0u))
        assertEquals(mapOf("a" to 2, "c" to 0), TagEditorRules.counts(usage))
    }

    @Test
    fun anyoneWhoCanEditAddsATag() {
        assertTrue(NewTagRules.canAdd("owner"))
        assertTrue(NewTagRules.canAdd("admin"))
        assertTrue(NewTagRules.canAdd("member"))
        assertFalse(NewTagRules.canAdd("viewer"))
        assertFalse(NewTagRules.canAdd(null))
    }

    @Test
    fun rightClickOpensTheTagPickerOnlyForRowsOfTheOpenWorkspace() {
        assertTrue(TaskRowRules.tagsOnRightClick("w1", "w1"))
        assertTrue(TaskRowRules.tagsOnRightClick("", "w1"))
        assertFalse(TaskRowRules.tagsOnRightClick("w2", "w1"))
    }
}
