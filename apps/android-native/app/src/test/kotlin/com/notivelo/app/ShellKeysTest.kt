package com.notivelo.app

import android.view.KeyEvent
import com.notivelo.app.ui.palette.PlainKeys
import com.notivelo.app.ui.palette.Regions
import com.notivelo.app.ui.palette.ShellKey
import com.notivelo.app.ui.palette.ShellKeys
import com.notivelo.app.ui.palette.ShortcutList
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The hardware shortcuts and the overlay's list. */
class ShellKeysTest {
    private fun key(code: Int, ctrl: Boolean = false, shift: Boolean = false, alt: Boolean = false, editing: Boolean = false) =
        ShellKeys.resolve(code, ctrl, shift, alt, editing)

    @Test fun `ctrl K and ctrl F open the palette`() {
        assertEquals(ShellKey.Palette, key(KeyEvent.KEYCODE_K, ctrl = true))
        assertEquals(ShellKey.Palette, key(KeyEvent.KEYCODE_F, ctrl = true))
    }

    @Test fun `ctrl K in an edited box is the link editor's only with a selection or in a link`() {
        assertNull(ShellKeys.resolve(KeyEvent.KEYCODE_K, true, false, false, editing = true, linkKey = true))
        assertEquals(ShellKey.Palette, ShellKeys.resolve(KeyEvent.KEYCODE_K, true, false, false, editing = true, linkKey = false))
        assertEquals(ShellKey.Undo, ShellKeys.resolve(KeyEvent.KEYCODE_Z, true, false, false, editing = false, linkKey = false))
        assertNull(ShellKeys.resolve(KeyEvent.KEYCODE_Z, true, false, false, editing = true, linkKey = false))
        assertEquals(ShellKey.Palette, key(KeyEvent.KEYCODE_F, ctrl = true, editing = true))
    }

    @Test fun `with a page open ctrl F finds in it and the search keeps ctrl K and ctrl shift F`() {
        assertEquals(ShellKey.FindInPage, ShellKeys.resolve(KeyEvent.KEYCODE_F, true, false, false, false, pageOpen = true))
        assertEquals(ShellKey.Palette, ShellKeys.resolve(KeyEvent.KEYCODE_F, true, true, false, false, pageOpen = true))
        assertEquals(ShellKey.Palette, ShellKeys.resolve(KeyEvent.KEYCODE_K, true, false, false, false, pageOpen = true))
        assertEquals(ShellKey.FindNext, ShellKeys.resolve(KeyEvent.KEYCODE_G, true, false, false, false, pageOpen = true))
        assertEquals(ShellKey.FindPrevious, ShellKeys.resolve(KeyEvent.KEYCODE_G, true, true, false, false, pageOpen = true))
        assertEquals(ShellKey.FindNext, ShellKeys.resolve(KeyEvent.KEYCODE_F3, false, false, false, false, pageOpen = true))
        assertEquals(ShellKey.FindPrevious, ShellKeys.resolve(KeyEvent.KEYCODE_F3, false, true, false, false, pageOpen = true))
        assertNull(key(KeyEvent.KEYCODE_G, ctrl = true))
        assertNull(key(KeyEvent.KEYCODE_F3))
    }

    @Test fun `ctrl P prints the open page also from an edited box`() {
        assertEquals(ShellKey.Print, ShellKeys.resolve(KeyEvent.KEYCODE_P, true, false, false, false, pageOpen = true))
        assertEquals(ShellKey.Print, ShellKeys.resolve(KeyEvent.KEYCODE_P, true, false, false, true, pageOpen = true))
        assertNull(ShellKeys.resolve(KeyEvent.KEYCODE_P, true, true, false, false, pageOpen = true))
        assertNull(ShellKeys.resolve(KeyEvent.KEYCODE_P, true, false, true, false, pageOpen = true))
        assertNull(key(KeyEvent.KEYCODE_P, ctrl = true))
        assertNull(ShellKeys.resolve(KeyEvent.KEYCODE_P, false, false, false, false, pageOpen = true))
    }

    @Test fun `find in page is case and accent blind and does not overlap`() {
        assertEquals(listOf(0 until 4, 9 until 13), com.notivelo.app.ui.page.PageFindRules.find("Café and cafe", "CAFE"))
        assertEquals(listOf(0 until 2, 2 until 4), com.notivelo.app.ui.page.PageFindRules.find("aaaa", "aa"))
        assertTrue(com.notivelo.app.ui.page.PageFindRules.find("text", " ").isEmpty())
    }

    @Test fun `overlay sidebar and regions`() {
        assertEquals(ShellKey.Shortcuts, key(KeyEvent.KEYCODE_SLASH, ctrl = true))
        assertEquals(ShellKey.Shortcuts, key(KeyEvent.KEYCODE_SLASH, ctrl = true, shift = true))
        assertEquals(ShellKey.ToggleSidebar, key(KeyEvent.KEYCODE_BACKSLASH, ctrl = true))
        assertEquals(ShellKey.ToggleRibbon, key(KeyEvent.KEYCODE_F1, ctrl = true))
        assertNull(key(KeyEvent.KEYCODE_F1))
        assertEquals(ShellKey.NextRegion, key(KeyEvent.KEYCODE_F6))
        assertEquals(ShellKey.PreviousRegion, key(KeyEvent.KEYCODE_F6, shift = true))
    }

    @Test fun `ctrl Z and ctrl shift Z or ctrl Y undo and redo outside an edited box`() {
        assertEquals(ShellKey.Undo, key(KeyEvent.KEYCODE_Z, ctrl = true))
        assertEquals(ShellKey.Redo, key(KeyEvent.KEYCODE_Z, ctrl = true, shift = true))
        assertEquals(ShellKey.Redo, key(KeyEvent.KEYCODE_Y, ctrl = true))
        // The box being edited answers these itself.
        assertNull(key(KeyEvent.KEYCODE_Z, ctrl = true, editing = true))
        assertNull(key(KeyEvent.KEYCODE_Y, ctrl = true, editing = true))
        assertNull(key(KeyEvent.KEYCODE_Z))
    }

    @Test fun `bare letters and other chords are left alone`() {
        assertNull(key(KeyEvent.KEYCODE_K))
        assertNull(key(KeyEvent.KEYCODE_SLASH))
        assertNull(key(KeyEvent.KEYCODE_K, ctrl = true, alt = true))
        assertNull(key(KeyEvent.KEYCODE_B, ctrl = true))
    }

    @Test fun `region order starts after the current one and wraps`() {
        assertEquals(listOf(1, 2, 3, 0), Regions.order(4, 0, 1))
        assertEquals(listOf(3, 2, 1, 0), Regions.order(4, 0, -1))
        assertEquals(listOf(0, 1, 2, 3), Regions.order(4, -1, 1))
        assertTrue(Regions.order(0, 0, 1).isEmpty())
    }

    @Test fun `overlay filter keeps matching rows and drops empty groups`() {
        assertEquals("Navigation", ShortcutList.groups.first().first)
        assertEquals("Task lists", ShortcutList.groups.last().first)
        assertTrue(ShortcutList.groups.flatMap { it.second }.any { it.title == "Turn line into task" && it.keys == listOf("Ctrl", "Enter") })
        val bold = ShortcutList.filtered("BOLD")
        assertEquals(listOf("Text"), bold.map { it.first })
        assertEquals(listOf("Bold"), bold.single().second.map { it.title })
        assertTrue(ShortcutList.filtered("zzz").isEmpty())
        assertEquals(ShortcutList.groups.size, ShortcutList.filtered(" ").size)
    }

    @Test fun `plain keys and g sequences`() {
        val k = PlainKeys()
        assertEquals("tasks.new", k.resolve('q', false, 0))
        assertEquals(PlainKeys.NEW_PAGE, k.resolve('n', false, 0))
        assertEquals("app.shortcuts", k.resolve('?', true, 0))
        assertNull(k.resolve('Q', true, 0))
        assertNull(k.resolve('g', false, 1000))
        assertEquals("nav.today", k.resolve('t', false, 1500))
        assertNull(k.resolve('g', false, 3000))
        assertEquals("nav.notes", k.resolve('n', false, 3100))
        // Too late: the second key is a key of its own.
        assertNull(k.resolve('g', false, 5000))
        assertEquals("tasks.new", k.resolve('q', false, 6300))
    }
}
