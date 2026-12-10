package com.notivelo.app

import com.notivelo.app.ink.InkFrame
import com.notivelo.app.ink.InkKind
import com.notivelo.app.ink.InkPick
import com.notivelo.app.ink.InkSelect
import com.notivelo.app.ink.InkSettings
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InkSelectTest {
    @Test
    fun aGestureThatStaysPutIsATap() {
        assertTrue(InkSelect.isTap(floatArrayOf(10f, 10f)))
        assertTrue(InkSelect.isTap(floatArrayOf(10f, 10f, 12f, 11f, 9f, 10f)))
        assertFalse(InkSelect.isTap(floatArrayOf(10f, 10f, 12f, 11f, 30f, 40f)))
    }

    @Test
    fun theIdentityWritesNothing() {
        assertTrue(InkSelect.isIdentity(floatArrayOf(1f, 0f, 0f, 1f, 0f, 0f)))
        assertFalse(InkSelect.isIdentity(floatArrayOf(1f, 0f, 0f, 1f, 3f, 0f)))
        assertFalse(InkSelect.isIdentity(floatArrayOf(1f, 0f)))
    }

    @Test
    fun aRecolourKeepsEachStrokesAlpha() {
        val groups = InkSelect.alphaGroups(listOf("a" to 0x1F2328FFL, "b" to 0xFACC1559L, "c" to 0xDC2626FFL))
        assertEquals(listOf("a", "c"), groups[0xFFL])
        assertEquals(listOf("b"), groups[0x59L])
    }

    @Test
    fun theCoreMatrixBecomesComposeColumnsAndRows() {
        // x' = a x + c y + e, y' = b x + d y + f
        val v = InkSelect.composeValues(floatArrayOf(2f, 3f, 4f, 5f, 6f, 7f))
        assertArrayEquals(floatArrayOf(2f, 3f, 0f, 0f, 4f, 5f, 0f, 0f, 0f, 0f, 1f, 0f, 6f, 7f, 0f, 1f), v, 0f)
    }

    @Test
    fun aPickNeedsStrokesAndAFrame() {
        assertFalse(InkPick.None.any)
        assertFalse(InkPick(listOf("a"), null).any)
        val p = InkPick(listOf("a"), InkFrame(1f, 2f, 11f, 22f))
        assertTrue(p.any)
        assertEquals(10f, p.frame!!.width, 0f)
        assertEquals(20f, p.frame!!.height, 0f)
        assertTrue(p.frame!!.contains(5f, 5f))
        assertFalse(p.frame!!.contains(0f, 5f))
    }

    @Test
    fun selectIsNotAPenOrAnEraser() {
        val s = InkSettings(open = true, kind = InkKind.Select)
        assertEquals(null, s.style())
        assertFalse(s.erasing)
    }
}
