package com.notivelo.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.dp
import com.notivelo.app.ink.CoreSelectGeom
import com.notivelo.app.ink.InkFrame
import com.notivelo.app.ink.InkKind
import com.notivelo.app.ink.InkPick
import com.notivelo.app.ink.InkSelectLive
import com.notivelo.app.ink.InkSettings
import com.notivelo.app.ink.inkSelectInput
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** The Select tool's gesture on a bare surface, with the real core's frame maths (handles, drag matrices) through uniffi. */
class InkSelectGestureTest {
    @get:Rule
    val compose = createComposeRule()

    private var lasso: FloatArray? = null
    private var tap: Pair<Float, Float>? = null
    private var matrix: FloatArray? = null

    private fun surface(pick: InkPick, finger: Boolean = true) {
        compose.setContent {
            val live = remember { InkSelectLive() }
            Box(
                Modifier
                    .size(400.dp)
                    .testTag("surface")
                    .inkSelectInput(
                        InkSettings(open = true, kind = InkKind.Select, finger = finger), pick, live, CoreSelectGeom, 0f, 0f,
                        { lasso = it }, { x, y -> tap = x to y }, { matrix = it },
                    ),
            )
        }
    }

    private val frame = InkPick(listOf("a"), InkFrame(100f, 100f, 200f, 200f))

    private fun pt(points: Float): Float = points * compose.density.density

    @Test
    fun aDragOnEmptyPageDrawsALasso() {
        surface(InkPick.None)
        compose.onNodeWithTag("surface").performTouchInput { swipe(Offset(pt(20f), pt(20f)), Offset(pt(80f), pt(300f)), 300) }
        compose.waitForIdle()
        val l = lasso
        assertNotNull(l)
        assertTrue("several points", l!!.size >= 4)
        assertNull(tap)
        assertNull(matrix)
    }

    @Test
    fun aTapPicksAtThatPoint() {
        surface(InkPick.None)
        compose.onNodeWithTag("surface").performTouchInput { down(Offset(pt(300f), pt(310f))); up() }
        compose.waitForIdle()
        val t = tap
        assertNotNull(t)
        assertEquals(300f, t!!.first, 1f)
        assertEquals(310f, t.second, 1f)
        assertNull(lasso)
    }

    @Test
    fun draggingTheBodyOfTheFrameMovesTheSelection() {
        surface(frame)
        compose.onNodeWithTag("surface").performTouchInput { swipe(Offset(pt(150f), pt(150f)), Offset(pt(190f), pt(170f)), 300) }
        compose.waitForIdle()
        val m = matrix
        assertNotNull(m)
        assertEquals(1f, m!![0], 1e-3f)
        assertEquals(40f, m[4], 1.5f)
        assertEquals(20f, m[5], 1.5f)
        assertNull(lasso)
    }

    @Test
    fun draggingACornerResizesTheSelection() {
        surface(frame)
        // The bottom right corner out by 100 points each way doubles the frame.
        compose.onNodeWithTag("surface").performTouchInput { swipe(Offset(pt(200f), pt(200f)), Offset(pt(300f), pt(300f)), 300) }
        compose.waitForIdle()
        val m = matrix
        assertNotNull(m)
        assertEquals(2f, m!![0], 0.05f)
        assertEquals(2f, m[3], 0.05f)
    }

    @Test
    fun aFingerDoesNothingUnlessDrawWithFingerIsOn() {
        surface(InkPick.None, finger = false)
        compose.onNodeWithTag("surface").performTouchInput { swipe(Offset(pt(20f), pt(20f)), Offset(pt(80f), pt(300f)), 300) }
        compose.waitForIdle()
        assertNull(lasso)
        assertNull(tap)
    }
}
