package com.notivelo.app

import com.notivelo.app.ui.page.BoxMenu
import com.notivelo.app.ui.page.BoxSelection
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BoxSelectionTest {
    @Test fun aTapEditsUntilSomethingIsSelected() {
        val s = BoxSelection()
        assertFalse(s.tapBox("a"))
        assertFalse(s.active)
    }

    @Test fun longPressSelectsAloneAndOpensTheMenu() {
        val s = BoxSelection()
        s.longPressBox("a", 10, 20)
        assertEquals(listOf("a"), s.ids)
        assertEquals(BoxMenu.OnBox("a", 10, 20), s.menu)
        // A tap on another box closes the menu and adds it; a second tap takes it off.
        assertTrue(s.tapBox("b"))
        assertNull(s.menu)
        assertEquals(listOf("a", "b"), s.ids)
        // A long press on a selected box keeps the group.
        s.longPressBox("b", 1, 1)
        assertEquals(listOf("a", "b"), s.ids)
        assertTrue(s.tapBox("b"))
        assertEquals(listOf("a"), s.ids)
        // A long press on an unselected box selects it alone.
        s.longPressBox("c", 0, 0)
        assertEquals(listOf("c"), s.ids)
    }

    @Test fun theDefaultBoxIsNeverSelected() {
        val s = BoxSelection()
        s.longPressBox("default", 0, 0)
        assertFalse(s.active)
        s.longPressBox("a", 0, 0)
        assertTrue(s.tapBox("default"))
        assertEquals(listOf("a"), s.ids)
    }

    @Test fun canvasMenuClearsTheSelection() {
        val s = BoxSelection()
        s.longPressBox("a", 0, 0)
        s.longPressCanvas(40.0, 80.0, 5, 6)
        assertTrue(s.ids.isEmpty())
        assertEquals(BoxMenu.OnCanvas(40.0, 80.0, 5, 6), s.menu)
        assertTrue(s.active)
        s.clear()
        assertFalse(s.active)
    }

    @Test fun boxesThatAreGoneDropOut() {
        val s = BoxSelection()
        s.longPressBox("a", 0, 0)
        s.tapBox("b")
        s.longPressBox("b", 0, 0)
        s.keepOnly(setOf("a"))
        assertEquals(listOf("a"), s.ids)
        assertNull(s.menu)
    }
}
