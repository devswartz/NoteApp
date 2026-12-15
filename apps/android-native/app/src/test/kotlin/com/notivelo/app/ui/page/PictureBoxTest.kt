package com.notivelo.app.ui.page

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PictureBoxTest {
    @Test fun widthFollowsThePictureThenItsNaturalWidthThenTheStoredWidth() {
        assertEquals(240.0, PictureBox.widthDp(240.0, 800.0, 360.0), 0.0)
        assertEquals(800.0, PictureBox.widthDp(null, 800.0, 360.0), 0.0)
        assertEquals(800.0, PictureBox.widthDp(0.0, 800.0, 360.0), 0.0)
        assertEquals(360.0, PictureBox.widthDp(null, null, 360.0), 0.0)
        assertEquals(360.0, PictureBox.widthDp(null, 0.0, 360.0), 0.0)
    }

    @Test fun aDragStartsPastFourDp() {
        assertFalse(PictureBox.dragging(3f, 2f, PictureBox.DRAG_SLOP))
        assertFalse(PictureBox.dragging(4f, 0f, PictureBox.DRAG_SLOP))
        assertTrue(PictureBox.dragging(4f, 1f, PictureBox.DRAG_SLOP))
        assertTrue(PictureBox.dragging(0f, -5f, PictureBox.DRAG_SLOP))
    }

    private val wide = BoxRect("main", 0.0, 0.0, 1200.0, 900.0, 1.0, wide = true)
    private val note = BoxRect("note", 100.0, 100.0, 300.0, 200.0, 3.0)
    private val front = BoxRect("front", 150.0, 150.0, 300.0, 200.0, 5.0)
    private val pic = BoxRect("pic", 200.0, 200.0, 240.0, 160.0, 9.0)

    @Test fun putBackGoesIntoTheTopmostOtherBoxHoldingThePicturesTopLeft() {
        assertEquals("front", PictureBox.putBackTarget(listOf(wide, note, front, pic), "pic", 200.0, 200.0))
        assertEquals("note", PictureBox.putBackTarget(listOf(wide, note, front, pic), "pic", 120.0, 120.0))
    }

    @Test fun putBackFallsBackToTheWideBoxThenTheNearest() {
        val far = BoxRect("far", 2000.0, 2000.0, 300.0, 100.0, 2.0)
        val near = BoxRect("near", 600.0, 100.0, 300.0, 100.0, 1.0)
        assertEquals("main", PictureBox.putBackTarget(listOf(far, wide.copy(h = 50.0), pic), "pic", 200.0, 200.0))
        assertEquals("near", PictureBox.putBackTarget(listOf(far, near, pic), "pic", 200.0, 200.0))
        assertNull(PictureBox.putBackTarget(listOf(pic), "pic", 200.0, 200.0))
    }

    @Test fun putBackIndexIsBeforeTheFirstBlockBelowThePicturesTop() {
        val tops = listOf(0 to 0.0, 1 to 30.0, 2 to 90.0)
        assertEquals(1, PictureBox.putBackIndex(tops, 10.0, 3))
        assertEquals(2, PictureBox.putBackIndex(tops, 30.0, 3))
        assertEquals(3, PictureBox.putBackIndex(tops, 200.0, 3))
        assertEquals(0, PictureBox.putBackIndex(tops, -5.0, 3))
        assertEquals(0, PictureBox.putBackIndex(emptyList(), 10.0, 0))
    }

    @Test fun blockTopsAreEachBlocksFirstLine() {
        val lines = listOf<Pair<Int?, Double>>(0 to 0.0, 0 to 20.0, null to 30.0, 1 to 40.0, 2 to 60.0, 2 to 80.0)
        assertEquals(listOf(0 to 0.0, 1 to 40.0, 2 to 60.0), PictureBox.blockTops(lines))
    }

    @Test fun aDropOnItsOwnBoxOrAPictureBoxIsOnTheCanvas() {
        assertEquals("note", PictureBox.dropTarget("note", "pic", setOf("pic", "other")))
        assertNull(PictureBox.dropTarget("pic", "pic", setOf("pic")))
        assertNull(PictureBox.dropTarget("other", "pic", setOf("pic", "other")))
        assertNull(PictureBox.dropTarget(null, "pic", emptySet()))
    }

    @Test fun anEditedPictureBoxPutsItsInsetOutsideThePicture() {
        assertEquals(Triple(89f, 93f, 262f), PictureBox.editedPlace(100f, 100f, 240f, 11f, 7f))
    }

    @Test fun boxRectHoldsAndMeasures() {
        assertTrue(note.holds(100.0, 300.0))
        assertFalse(note.holds(99.0, 150.0))
        assertEquals(0.0, note.distance(150.0, 150.0), 0.0)
        assertEquals(5.0, note.distance(403.0, 304.0), 1e-9)
    }
}
