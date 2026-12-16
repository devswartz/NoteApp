package com.notivelo.app.ui.page

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ImageBesideTest {
    // A picture 0..300 wide, 20..220 tall, in a box 900 wide.
    private fun band(x: Float, y: Float) = ImageBeside.inBand(20f, 220f, 300f, 900f, x, y, ImageBeside.GAP)

    @Test fun gapIs48() {
        assertEquals(48f, ImageBeside.GAP, 0f)
    }

    @Test fun wellRightOfThePictureAndLevelWithItIsInTheBand() {
        assertTrue(band(500f, 100f))
        assertTrue(band(349f, 20f))
        assertTrue(band(900f, 220f))
    }

    @Test fun within48OfThePictureKeepsTheCaret() {
        assertFalse(band(348f, 100f))
        assertFalse(band(320f, 100f))
        assertFalse(band(100f, 100f))
    }

    @Test fun aboveBelowOrPastTheBoxIsNot() {
        assertFalse(band(500f, 19f))
        assertFalse(band(500f, 221f))
        assertFalse(band(901f, 100f))
    }

    @Test fun theGapScalesWithTheUnit() {
        // In px at density 2: 96 px past the picture's right edge.
        assertFalse(ImageBeside.inBand(40f, 440f, 600f, 1800f, 690f, 100f, ImageBeside.GAP * 2f))
        assertTrue(ImageBeside.inBand(40f, 440f, 600f, 1800f, 697f, 100f, ImageBeside.GAP * 2f))
    }

    @Test fun newBoxIsAtTheTapWithItsFirstLineLevelWithThePicture() {
        // The box at (0, 0); tap at 500 dp in it; the picture's top 17 dp down (7 padding + 10): the new box's top is 10, so its
        // text (7 in) starts at 17, level with the picture.
        assertEquals(500.0 to 10.0, ImageBeside.newBoxAt(0.0, 0.0, 500f, 17f))
        assertEquals(620.0 to 210.0, ImageBeside.newBoxAt(120.0, 200.0, 500f, 17f))
        // Never above the page's top.
        assertEquals(500.0 to 0.0, ImageBeside.newBoxAt(0.0, 0.0, 500f, 3f))
    }
}
