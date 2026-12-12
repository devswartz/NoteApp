package com.notivelo.app.edit

import org.junit.Assert.assertEquals
import org.junit.Test

class ImageResizeTest {
    @Test fun widthFollowsTheFingerWithinTheRoom() {
        assertEquals(360f, ImageResize.width(300f, 60f, 600f), 0.01f)
        assertEquals(600f, ImageResize.width(300f, 900f, 600f), 0.01f)
        assertEquals(48f, ImageResize.width(300f, -400f, 600f), 0.01f)
        assertEquals(301f, ImageResize.width(300f, 0.6f, 600f), 0.01f)
    }

    @Test fun heightKeepsTheAspect() {
        assertEquals(200f to 150f, ImageResize.size(200f, 800, 600))
        assertEquals(100f to 60f, ImageResize.size(100f, 0, 0))
    }

    @Test fun commandHasPositionWidthAndHeight() {
        assertEquals("setImageWidth" to "{\"pos\":12,\"width\":320,\"height\":180}", ImageResize.command(12, 320f, 1600, 900))
    }
}
