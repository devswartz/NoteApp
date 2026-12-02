package com.notivelo.app

import com.notivelo.app.ui.tasks.MonthMode
import com.notivelo.app.ui.tasks.RepeatDraft
import com.notivelo.app.ui.tasks.RepeatEnd
import com.notivelo.app.ui.tasks.previewLabel
import com.notivelo.app.ui.tasks.repeatPreviewStart
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate

class RepeatEditorTest {
    @Test fun weeklyOnDays() {
        val r = RepeatDraft(interval = "2", freq = "week", weekdays = setOf(4, 1)).toRule()!!
        assertEquals("week", r.freq)
        assertEquals(2u, r.interval)
        assertEquals(listOf(1u, 4u), r.byWeekday)
    }

    @Test fun invalidFieldsGiveNoRule() {
        assertNull(RepeatDraft(interval = "0").toRule())
        assertNull(RepeatDraft(interval = "366").toRule())
        assertNull(RepeatDraft(interval = "").toRule())
        assertNull(RepeatDraft(end = RepeatEnd.Until, until = "2026-13-01").toRule())
        assertNull(RepeatDraft(freq = "month", monthMode = MonthMode.Day, monthDay = "32").toRule())
        assertNull(RepeatDraft(end = RepeatEnd.Count, count = "0").toRule())
    }

    @Test fun monthlyChoices() {
        assertEquals(-1, RepeatDraft(freq = "month", monthMode = MonthMode.Last).toRule()!!.byMonthDay)
        assertEquals(15, RepeatDraft(freq = "month", monthMode = MonthMode.Day, monthDay = "15").toRule()!!.byMonthDay)
        val nth = RepeatDraft(freq = "month", monthMode = MonthMode.Nth, nthN = 2, nthWeekday = 2).toRule()!!.byNthWeekday!!
        assertEquals(2, nth.n.toInt())
        assertEquals(2, nth.weekday.toInt())
        assertNull(RepeatDraft(freq = "month").toRule()!!.byMonthDay)
    }

    @Test fun endsAndBasis() {
        val r = RepeatDraft(freq = "day", end = RepeatEnd.Until, until = "2026-12-31", fromCompletion = true).toRule()!!
        assertEquals("2026-12-31", r.until)
        assertEquals("completion", r.basis)
        assertEquals(5u, RepeatDraft(freq = "day", end = RepeatEnd.Count, count = "5").toRule()!!.count)
    }

    @Test fun weekdayHasNoInterval() {
        assertNull(RepeatDraft(freq = "weekday", interval = "3").toRule()!!.interval)
    }

    @Test fun roundTrip() {
        val rule = RepeatDraft(interval = "3", freq = "month", monthMode = MonthMode.Nth, nthN = -1, nthWeekday = 5, end = RepeatEnd.Count, count = "8", fromCompletion = true).toRule()
        assertEquals(rule, RepeatDraft.from(rule).toRule())
        assertEquals("week", RepeatDraft.from(null).freq)
    }

    @Test fun previewStartAndLabel() {
        val today = LocalDate.of(2026, 12, 1)
        assertEquals("2026-12-05", repeatPreviewStart("2026-12-05", today))
        assertEquals("2026-12-01", repeatPreviewStart(null, today))
        assertEquals("Tue 1 Dec 2026", previewLabel("2026-12-01"))
        assertEquals("Sun 6 Dec 2026", previewLabel("2026-12-06"))
    }
}
