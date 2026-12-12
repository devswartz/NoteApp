package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable
import com.notivelo.core.TaskNthWeekday
import com.notivelo.core.TaskRecurrence
import java.time.LocalDate

/** How a monthly rule picks its day: the due date's own day, a day number, the last day, or "the 2nd Tuesday". */
enum class MonthMode { SameDay, Day, Last, Nth }

/** How a rule ends. */
enum class RepeatEnd { Never, Until, Count }

/**
 * The custom-repeat editor's form (the web's `RecurrenceEditor`): every n units, the weekdays (weekly), the day (monthly), an end
 * and what the next date counts from. Pure, so the rules are tested: [toRule] is null while the form is not valid.
 */
data class RepeatDraft(
    val interval: String = "1",
    val freq: String = "week",
    val weekdays: Set<Int> = emptySet(),
    val monthMode: MonthMode = MonthMode.SameDay,
    val monthDay: String = "1",
    val nthN: Int = 1,
    val nthWeekday: Int = 1,
    val end: RepeatEnd = RepeatEnd.Never,
    val until: String = "",
    val count: String = "10",
    val fromCompletion: Boolean = false,
) {
    fun toRule(): TaskRecurrence? {
        val n = interval.trim().toIntOrNull() ?: return null
        if (n !in 1..365) return null
        val until = if (end == RepeatEnd.Until) (until.trim().takeIf { isDate(it) } ?: return null) else null
        val count = if (end == RepeatEnd.Count) (count.trim().toIntOrNull()?.takeIf { it in 1..999 } ?: return null).toUInt() else null
        val basis = if (fromCompletion) "completion" else null
        return when (freq) {
            "weekday" -> TaskRecurrence(freq = "weekday", until = until, count = count, basis = basis)
            "week" -> TaskRecurrence(
                freq = "week", interval = n.toUInt(), byWeekday = weekdays.takeIf { it.isNotEmpty() }?.sorted()?.map { it.toUInt() },
                until = until, count = count, basis = basis,
            )
            "month" -> {
                val day: Int? = when (monthMode) {
                    MonthMode.Day -> monthDay.trim().toIntOrNull()?.takeIf { it in 1..31 } ?: return null
                    MonthMode.Last -> -1
                    else -> null
                }
                val nth = if (monthMode == MonthMode.Nth) TaskNthWeekday(nthN.toByte(), nthWeekday.toUByte()) else null
                TaskRecurrence(freq = "month", interval = n.toUInt(), byMonthDay = day, byNthWeekday = nth, until = until, count = count, basis = basis)
            }
            "day", "year" -> TaskRecurrence(freq = freq, interval = n.toUInt(), until = until, count = count, basis = basis)
            else -> null
        }
    }

    companion object {
        fun isDate(s: String): Boolean = runCatching { LocalDate.parse(s) }.isSuccess

        /** The form for an existing rule (a new one starts as "every week"). */
        fun from(rule: TaskRecurrence?): RepeatDraft {
            if (rule == null) return RepeatDraft()
            val month = when {
                rule.byNthWeekday != null -> MonthMode.Nth
                rule.byMonthDay == -1 -> MonthMode.Last
                rule.byMonthDay != null -> MonthMode.Day
                else -> MonthMode.SameDay
            }
            return RepeatDraft(
                interval = (rule.interval ?: 1u).toString(),
                freq = rule.freq,
                weekdays = rule.byWeekday?.map { it.toInt() }?.toSet().orEmpty(),
                monthMode = month,
                monthDay = rule.byMonthDay?.takeIf { it > 0 }?.toString() ?: "1",
                nthN = rule.byNthWeekday?.n?.toInt() ?: 1,
                nthWeekday = rule.byNthWeekday?.weekday?.toInt() ?: 1,
                end = when {
                    rule.until != null -> RepeatEnd.Until
                    rule.count != null -> RepeatEnd.Count
                    else -> RepeatEnd.Never
                },
                until = rule.until.orEmpty(),
                count = rule.count?.toString() ?: "10",
                fromCompletion = rule.basis == "completion",
            )
        }
    }
}

/** The preview start: the task's due date, else today. */
fun repeatPreviewStart(due: String?, today: LocalDate): String = due?.takeIf { RepeatDraft.isDate(it) } ?: today.toString()

private val DAY_LETTERS = listOf("S", "M", "T", "W", "T", "F", "S")
private val DAY_NAMES = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")
private val NTH = listOf(1 to "1st", 2 to "2nd", 3 to "3rd", 4 to "4th", -1 to "last")

/** The custom editor's dialog: the form and the next four dates ([preview] asks the core). */
@Composable
fun RepeatEditor(
    current: TaskRecurrence?,
    start: String,
    preview: (TaskRecurrence, String) -> List<String>,
    onSave: (TaskRecurrence) -> Unit,
    onDismiss: () -> Unit,
) {
    val p = pal()
    var d by remember { mutableStateOf(RepeatDraft.from(current)) }
    val rule = d.toRule()
    val next = remember(rule, start) { rule?.let { preview(it, start) }.orEmpty() }
    PickerDialog("Custom repeat", onDismiss) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                WText("Every", 14f, p.text, lineHeight = 1.3f)
                if (d.freq != "weekday") NumberField(d.interval, 56, "repeat-interval") { d = d.copy(interval = it) }
            }
            Chips(listOf("day" to "days", "week" to "weeks", "month" to "months", "year" to "years", "weekday" to "weekdays"), d.freq, "repeat-freq") { d = d.copy(freq = it) }
            if (d.freq == "week") {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (i in 0..6) Pill(DAY_LETTERS[i], i in d.weekdays, "repeat-day-$i") { d = d.copy(weekdays = if (i in d.weekdays) d.weekdays - i else d.weekdays + i) }
                }
            }
            if (d.freq == "month") {
                Chips(listOf(MonthMode.SameDay to "Same day", MonthMode.Day to "Day…", MonthMode.Last to "Last day", MonthMode.Nth to "The…"), d.monthMode, "repeat-month") { d = d.copy(monthMode = it) }
                if (d.monthMode == MonthMode.Day) NumberField(d.monthDay, 56, "repeat-month-day") { d = d.copy(monthDay = it) }
                if (d.monthMode == MonthMode.Nth) {
                    Chips(NTH.map { it.first to it.second }, d.nthN, "repeat-nth") { d = d.copy(nthN = it) }
                    Chips((0..6).map { it to DAY_NAMES[it].take(3) }, d.nthWeekday, "repeat-nth-day") { d = d.copy(nthWeekday = it) }
                }
            }
            WText("Ends", 12f, p.textMuted, weight = 600, lineHeight = 1.3f)
            Chips(listOf(RepeatEnd.Never to "Never", RepeatEnd.Until to "On a date", RepeatEnd.Count to "After…"), d.end, "repeat-end") { d = d.copy(end = it) }
            if (d.end == RepeatEnd.Until) TextBox(d.until, "YYYY-MM-DD", !RepeatDraft.isDate(d.until.trim()) && d.until.isNotEmpty(), "repeat-until") { d = d.copy(until = it) }
            if (d.end == RepeatEnd.Count) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                NumberField(d.count, 64, "repeat-count") { d = d.copy(count = it) }
                WText("times", 14f, p.text, lineHeight = 1.3f)
            }
            Chips(listOf(false to "From the due date", true to "From when it is done"), d.fromCompletion, "repeat-basis") { d = d.copy(fromCompletion = it) }
            Column(Modifier.fillMaxWidth().background(p.bgSubtle, RoundedCornerShape(8.dp)).padding(10.dp).testTag("repeat-preview")) {
                WText("Next dates", 12f, p.textMuted, weight = 600, lineHeight = 1.3f)
                Spacer(Modifier.height(4.dp))
                if (next.isEmpty()) WText(if (rule == null) "Check the fields above." else "No dates.", 13f, p.textMuted, lineHeight = 1.4f)
                for (date in next) WText(previewLabel(date), 13f, p.text, lineHeight = 1.5f)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                PickerButton("Cancel", false) { onDismiss() }
                Spacer(Modifier.weight(1f))
                PickerButton("Save", true, enabled = rule != null) { rule?.let(onSave) }
            }
        }
    }
}

/** "Mon 15 Dec 2026" for a YYYY-MM-DD date. */
fun previewLabel(date: String): String = runCatching {
    val d = LocalDate.parse(date)
    "${DAY_NAMES[d.dayOfWeek.value % 7].take(3)} ${d.dayOfMonth} ${d.month.name.take(3).lowercase().replaceFirstChar { it.uppercase() }} ${d.year}"
}.getOrDefault(date)

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun <T> Chips(options: List<Pair<T, String>>, selected: T, tag: String, onPick: (T) -> Unit) {
    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for ((value, label) in options) Pill(label, value == selected, "$tag-$label", wide = true) { onPick(value) }
    }
}

@Composable
private fun Pill(label: String, on: Boolean, tag: String, wide: Boolean = false, onClick: () -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(if (wide) 8.dp else 16.dp)
    Box(
        Modifier.testTag(tag).height(32.dp).then(if (wide) Modifier else Modifier.width(32.dp))
            .background(if (on) p.accentSolid else p.bgSubtle, shape)
            .border(1.dp, if (on) p.accentSolid else p.border, shape)
            .tappable(onClick).then(if (wide) Modifier.padding(horizontal = 10.dp) else Modifier),
        contentAlignment = Alignment.Center,
    ) { WText(label, 13f, if (on) p.textOnAccent else p.text, weight = 500, lineHeight = 1f, maxLines = 1) }
}

@Composable
private fun NumberField(value: String, widthDp: Int, tag: String, onChange: (String) -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    BasicTextField(
        value = value, onValueChange = { v -> if (v.length <= 3 && v.all { it.isDigit() }) onChange(v) },
        textStyle = WebType.style(16f, 400, 1.3f).copy(color = p.text),
        cursorBrush = SolidColor(p.accent), singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        modifier = Modifier.testTag(tag).width(widthDp.dp).background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(horizontal = 10.dp, vertical = 8.dp),
    )
}

@Composable
private fun TextBox(value: String, placeholder: String, invalid: Boolean, tag: String, onChange: (String) -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    BasicTextField(
        value = value, onValueChange = onChange,
        textStyle = WebType.style(16f, 400, 1.3f).copy(color = p.text),
        cursorBrush = SolidColor(p.accent), singleLine = true,
        modifier = Modifier.testTag(tag).fillMaxWidth().background(p.bgSubtle, shape).border(1.dp, if (invalid) p.danger else p.border, shape).padding(12.dp),
        decorationBox = { inner ->
            Box {
                if (value.isEmpty()) WText(placeholder, 16f, p.textPlaceholder, lineHeight = 1.3f)
                inner()
            }
        },
    )
}

/** A rule in words, from the core's `describeRecurrence` (weekdays, "2nd Tuesday", end); "Does not repeat" for none. */
fun repeatLabel(rule: TaskRecurrence?, due: String?): String {
    if (rule == null) return com.notivelo.app.data.TaskEdit.describeRepeat(null)
    return runCatching { com.notivelo.core.describeRecurrence(rule, due) }.getOrElse { com.notivelo.app.data.TaskEdit.describeRepeat(rule) }
}
