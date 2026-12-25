package com.notivelo.app

import com.notivelo.app.ui.workspace.LockIdle
import com.notivelo.app.ui.workspace.LockIdle.Step
import org.junit.Assert.assertEquals
import org.junit.Test

class LockIdleTest {
    private val min = 60_000L

    @Test
    fun nothingToDoRightAfterUnlocking() = assertEquals(Step.Wait, LockIdle.next(5_000, 0, 0))

    @Test
    fun activityIsKeptAliveAtMostOnceAMinute() {
        assertEquals(Step.Wait, LockIdle.next(30_000, 20_000, 0))
        assertEquals(Step.KeepAlive, LockIdle.next(60_000, 20_000, 0))
    }

    @Test
    fun noKeepAliveWithoutActivitySinceTheLastOne() = assertEquals(Step.Wait, LockIdle.next(4 * min, 30_000, 60_000))

    @Test
    fun anUnattendedOpenPageLocksAfterTheIdleTime() {
        assertEquals(Step.Wait, LockIdle.next(5 * min - 1, 0, 0))
        assertEquals(Step.Lock, LockIdle.next(5 * min, 0, 0))
    }

    @Test
    fun theIdleTimeCanBeGivenAndZeroMeansFiveMinutes() {
        assertEquals(Step.Lock, LockIdle.next(2 * min, 0, 0, 2 * min))
        assertEquals(Step.Wait, LockIdle.next(4 * min, 0, 0, 0))
    }
}
