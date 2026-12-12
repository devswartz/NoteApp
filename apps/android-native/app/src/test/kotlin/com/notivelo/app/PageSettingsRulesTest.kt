package com.notivelo.app

import com.notivelo.app.ui.page.PageSettingsRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PageSettingsRulesTest {
    @Test fun theCoresColoursAndRulesInTheMenusOrder() {
        assertEquals(listOf("none", "yellow", "green", "blue", "purple", "pink", "grey"), PageSettingsRules.colors)
        assertEquals(listOf("none", "lines", "grid"), PageSettingsRules.rules.map { it.value })
    }

    @Test fun onlyAChangeIsWritten() {
        assertEquals("blue", PageSettingsRules.colorChange("none", "blue"))
        assertNull(PageSettingsRules.colorChange("blue", "blue"))
        assertNull(PageSettingsRules.colorChange("none", "teal"))
        assertEquals("grid", PageSettingsRules.rulesChange("lines", "grid"))
        assertNull(PageSettingsRules.rulesChange("grid", "grid"))
        assertNull(PageSettingsRules.rulesChange("none", "dots"))
    }
}
