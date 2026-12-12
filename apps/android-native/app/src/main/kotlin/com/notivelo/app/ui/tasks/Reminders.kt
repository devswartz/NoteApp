package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable
import com.notivelo.core.ReminderSpec
import com.notivelo.core.TaskReminder
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The colours new tags take in turn (the web's tag palette). */
object TagColors {
    val all = listOf("#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#6b7280")
    fun next(existing: Int): String = all[existing.mod(all.size)]
}

/** Reminder words (the web's `ReminderPicker`). */
object ReminderWords {
    /** The offsets the picker offers, in minutes before the due time (or the default reminder time on a date-only task). */
    val presets = listOf(0 to "At the time of the task", 10 to "10 minutes before", 30 to "30 minutes before", 60 to "1 hour before", 1440 to "1 day before")

    fun before(minutes: Int): String = when {
        minutes == 0 -> "At the time of the task"
        minutes % 1440 == 0 -> plural(minutes / 1440, "day") + " before"
        minutes % 60 == 0 -> plural(minutes / 60, "hour") + " before"
        else -> plural(minutes, "minute") + " before"
    }

    fun describe(r: TaskReminder, zone: ZoneId = ZoneId.systemDefault()): String = when (val s = r.spec) {
        is ReminderSpec.Before -> before(s.minutes.toInt())
        is ReminderSpec.At -> try {
            DateTimeFormatter.ofPattern("EEE d MMM, HH:mm", Locale.UK).format(Instant.parse(s.at).atZone(zone))
        } catch (e: Exception) {
            s.at
        }
    }

    private fun plural(n: Int, word: String) = "$n $word" + if (n == 1) "" else "s"
}

/** "Add reminder": the offsets before the due time; a task without a date says when it would fire. */
@Composable
fun ReminderPicker(hasDate: Boolean, onPick: (Int) -> Unit, onDismiss: () -> Unit) {
    val p = pal()
    PickerDialog("Add reminder", onDismiss) {
        if (!hasDate) {
            WText("Reminders fire once the task has a due date.", 13f, p.textMuted, Modifier.padding(horizontal = 16.dp, vertical = 6.dp), lineHeight = 1.4f, maxLines = 2)
        }
        for ((minutes, label) in ReminderWords.presets) PickerRow(label, false, { onPick(minutes) }) { LIcon(Ic.bell, 15.dp, p.text2) }
    }
}

/** The tag picker's "Create tag" line: a name and a + (an existing name is ticked instead of made again). */
@Composable
fun CreateTagRow(onCreate: (String) -> Unit) {
    val p = pal()
    var name by remember { mutableStateOf("") }
    val shape = RoundedCornerShape(8.dp)
    val submit = {
        if (name.isNotBlank()) onCreate(name.trim())
        name = ""
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        BasicTextField(
            value = name, onValueChange = { name = it.take(40) },
            singleLine = true,
            textStyle = WebType.style(15f, 400, 1.3f).copy(color = p.text),
            cursorBrush = SolidColor(p.accent),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            modifier = Modifier.weight(1f).background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(horizontal = 10.dp, vertical = 9.dp),
            decorationBox = { inner ->
                Box {
                    if (name.isEmpty()) WText("New tag", 15f, p.textPlaceholder, lineHeight = 1.3f)
                    inner()
                }
            },
        )
        Box(Modifier.size(36.dp).background(if (name.isBlank()) p.bgHover else p.accentSolid, shape).tappable { submit() }, contentAlignment = Alignment.Center) {
            LIcon(Ic.plus, 16.dp, if (name.isBlank()) p.textMuted else p.textOnAccent)
        }
    }
}
