package com.notivelo.app

import com.notivelo.app.data.SettingsSection
import com.notivelo.app.ui.settings.Shortcuts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ShortcutsTest {
    @Test
    fun everyShortcutHasATitleAndKeys() {
        assertTrue(Shortcuts.groups.size >= 3)
        for ((group, list) in Shortcuts.groups) {
            assertTrue(group, list.isNotEmpty())
            for (s in list) {
                assertTrue(s.title, s.title.isNotBlank())
                assertTrue(s.title, s.keys.isNotEmpty() && s.keys.all { it.isNotBlank() })
            }
        }
    }

    @Test
    fun editingKeysAreListedOncePerChord() {
        val chords = Shortcuts.groups.flatMap { it.second }.map { it.keys.joinToString("+") }
        assertEquals(chords.size, chords.toSet().size)
    }

    @Test
    fun settingsSectionsAreGroupedAccountThenApp() {
        val groups = SettingsSection.of(false).map { it.group }.distinct()
        assertEquals(listOf("Account", "App"), groups)
        assertEquals("About", SettingsSection.of(false).last().title)
        assertEquals(listOf("Account", "App"), SettingsSection.groups(false))
        assertEquals(listOf("Workspace"), SettingsSection.groups(true))
    }
}
