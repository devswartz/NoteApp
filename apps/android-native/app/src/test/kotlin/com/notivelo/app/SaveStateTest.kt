package com.notivelo.app

import com.notivelo.app.data.PageStatus
import com.notivelo.app.data.SaveState
import org.junit.Assert.assertEquals
import org.junit.Test

class SaveStateTest {
    @Test
    fun syncedAndNothingUnsentIsSaved() = assertEquals(SaveState.Saved, SaveState.of(PageStatus.Synced, 0))

    @Test
    fun unsentEditsAreSaving() = assertEquals(SaveState.Saving, SaveState.of(PageStatus.Synced, 3))

    @Test
    fun theConnectionDecidesTheRest() {
        assertEquals(SaveState.Connecting, SaveState.of(PageStatus.Connecting, 0))
        assertEquals(SaveState.Offline, SaveState.of(PageStatus.Offline, 2))
        assertEquals(SaveState.Offline, SaveState.of(PageStatus.Ended, 0))
    }

    @Test
    fun labelsAndPolling() {
        assertEquals("Saving…", SaveState.Saving.label)
        assertEquals(500L, SaveState.pollMillis(1, false))
        assertEquals(2000L, SaveState.pollMillis(0, false))
    }
}
