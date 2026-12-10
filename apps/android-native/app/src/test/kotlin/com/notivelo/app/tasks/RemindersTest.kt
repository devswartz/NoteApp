package com.notivelo.app.tasks

import com.notivelo.app.ui.tasks.ReminderWords
import com.notivelo.app.ui.tasks.TagColors
import com.notivelo.core.ReminderSpec
import com.notivelo.core.TaskReminder
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

class RemindersTest {
    private fun reminder(spec: ReminderSpec) = TaskReminder(id = "r", taskId = "t", spec = spec, nextFireAt = null, lastFiredAt = null)

    @Test
    fun wordsForOffsetsAndTimes() {
        assertEquals("At the time of the task", ReminderWords.describe(reminder(ReminderSpec.Before(0u))))
        assertEquals("10 minutes before", ReminderWords.describe(reminder(ReminderSpec.Before(10u))))
        assertEquals("1 hour before", ReminderWords.describe(reminder(ReminderSpec.Before(60u))))
        assertEquals("2 hours before", ReminderWords.describe(reminder(ReminderSpec.Before(120u))))
        assertEquals("1 day before", ReminderWords.describe(reminder(ReminderSpec.Before(1440u))))
        assertEquals("90 minutes before", ReminderWords.describe(reminder(ReminderSpec.Before(90u))))
        assertEquals("Tue 1 Dec, 09:30", ReminderWords.describe(reminder(ReminderSpec.At("2026-12-01T09:30:00Z")), ZoneId.of("UTC")))
        assertEquals("soon", ReminderWords.describe(reminder(ReminderSpec.At("soon"))))
    }

    @Test
    fun tagColoursCycle() {
        assertEquals(TagColors.all[0], TagColors.next(0))
        assertEquals(TagColors.all[1], TagColors.next(TagColors.all.size + 1))
    }
}
