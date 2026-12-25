package com.notivelo.app.tasks

import com.notivelo.app.ui.tasks.NewTagRules
import com.notivelo.app.ui.tasks.TagEnterDo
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
