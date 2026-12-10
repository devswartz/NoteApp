package com.notivelo.app.edit

import com.notivelo.core.CodeLanguage
import com.notivelo.core.TableState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TableToolsTest {
    @Test fun menuHasEveryCommandInTheWebsOrder() {
        val ids = TableTools.all(TableState(true, false, false)).map { it.id }
        assertEquals(
            listOf("addRowBefore", "addRowAfter", "addColumnBefore", "addColumnAfter", "toggleHeaderRow", "mergeCells", "splitCell", "deleteRow", "deleteColumn", "deleteTable"),
            ids,
        )
    }

    @Test fun stateEnablesMergeSplitAndPressesHeaderRow() {
        val off = TableTools.all(TableState(false, false, false)).associateBy { it.id }
        assertFalse(off.getValue("mergeCells").enabled)
        assertFalse(off.getValue("splitCell").enabled)
        assertFalse(off.getValue("toggleHeaderRow").pressed)
        val on = TableTools.all(TableState(true, true, true)).associateBy { it.id }
        assertTrue(on.getValue("mergeCells").enabled)
        assertTrue(on.getValue("splitCell").enabled)
        assertTrue(on.getValue("toggleHeaderRow").pressed)
        assertTrue(on.getValue("deleteTable").danger)
        assertFalse(on.getValue("addRowAfter").danger)
    }

    @Test fun smallRibbonsShowTwoButtonsWideOnesSeven() {
        val s = TableState(true, false, false)
        assertEquals(listOf("addRowAfter", "addColumnAfter"), TableTools.ribbon(s, true).map { it.id })
        val wide = TableTools.ribbon(s, false).map { it.id }
        assertEquals(7, wide.size)
        assertFalse(wide.any { it.startsWith("delete") })
    }

    private val langs = listOf(CodeLanguage("", "Auto-detect"), CodeLanguage("typescript", "TypeScript"), CodeLanguage("python", "Python"))

    @Test fun codeLanguageNames() {
        assertEquals("TypeScript", CodeLang.name("typescript", langs))
        assertEquals("Auto-detect", CodeLang.name("", emptyList()))
        assertEquals("cobol", CodeLang.name("cobol", langs))
    }

    @Test fun codeLanguageItemsPutAnUnlistedOneFirstAndAlwaysOfferAuto() {
        assertEquals(langs, CodeLang.items("python", langs))
        assertEquals(listOf("cobol", "", "typescript", "python"), CodeLang.items("cobol", langs).map { it.id })
        assertEquals(listOf("", "rust"), CodeLang.items("", listOf(CodeLanguage("rust", "Rust"))).map { it.id })
    }

    @Test fun codeLanguageCommand() {
        assertEquals("setCodeLanguage" to "{\"language\":\"python\"}", CodeLang.command("python"))
        assertEquals("setCodeLanguage" to "{\"language\":\"\"}", CodeLang.command(""))
    }

    @Test fun phonesGetATableButtonInTablesOnly() {
        val t = TableState(true, false, false)
        assertTrue(TableTools.phoneButton(true, t, false))
        assertFalse(TableTools.phoneButton(true, null, false))
        assertFalse(TableTools.phoneButton(false, t, false))
        assertFalse(TableTools.phoneButton(true, t, true))
    }
}
