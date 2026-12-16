package com.notivelo.app.tasks

import com.notivelo.app.ui.tasks.SwipeRules
import org.junit.Assert.assertEquals
import org.junit.Test

class SwipeRulesTest {
    @Test
    fun clampsToTheSidesWithActions() {
        assertEquals(50f, SwipeRules.clamp(50f, 400f, hasRight = true, hasLeft = false))
        assertEquals(0f, SwipeRules.clamp(-50f, 400f, hasRight = true, hasLeft = false))
        assertEquals(0f, SwipeRules.clamp(50f, 400f, hasRight = false, hasLeft = true))
        assertEquals(340f, SwipeRules.clamp(1000f, 400f, hasRight = true, hasLeft = true))
        assertEquals(-340f, SwipeRules.clamp(-1000f, 400f, hasRight = true, hasLeft = true))
    }

    @Test
    fun armsPastAThird() {
        assertEquals(0, SwipeRules.armed(100f, 400f))
        assertEquals(1, SwipeRules.armed(130f, 400f))
        assertEquals(-1, SwipeRules.armed(-130f, 400f))
    }
}
