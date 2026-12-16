package com.notivelo.app.edit

import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.IntOffset
import com.notivelo.app.look.WebType
import com.notivelo.core.Task

/**
 * A task line's title being edited inside a box (the web's `TaskRef.tsx` title input): the engine's frame says which
 * task line has the keyboard (`focus_task_id`); the view asks for a field over that line's title, in view px.
 */
data class TaskTitleRequest(
    val taskId: String,
    val title: String,
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    /** Where the caret starts in the title (a tap's character offset); -1: at its end. */
    val caret: Int = -1,
)

/**
 * A press on a task's drawn title in a box that is not being edited (ui/page/Blocks.kt TaskLine): the character under it.
 * The editor's first tap (BoxEditor) puts the title field's caret there, as later taps do; the drawn line and the edited
 * one are not laid out alike, so the tap's point alone, read in the editor, would not land on the same character.
 */
object TitlePress {
    private class Press(val taskId: String, val caret: Int, val at: Long)

    private var pending: Press? = null

    fun press(taskId: String, caret: Int) {
        pending = Press(taskId, caret, android.os.SystemClock.uptimeMillis())
    }

    /** The task and caret of a press made just now (then forgotten); null when there was none. */
    fun take(): Pair<String, Int>? {
        val p = pending ?: return null
        pending = null
        return if (android.os.SystemClock.uptimeMillis() - p.at <= 3000L) p.taskId to p.caret else null
    }

    /** A press that was not on a task line: a pending one is stale. */
    fun clear() {
        pending = null
    }
}

/** Where a tap on a task line lands, and which title to draw. Pure, for the tests. */
object TaskLines {
    enum class Hit { Circle, Title }

    /** The circle takes the first 30 dp of the line (web: 18 px circle with a 6 px hit margin either side). */
    fun hit(xInLine: Float, density: Float): Hit = if (xInLine < 30f * density) Hit.Circle else Hit.Title

    /**
     * The title to draw: what was typed here (the task list may not have caught up yet) until the task list says the
     * same, then the task list's; "Task" when neither knows (the web's placeholder for an untitled task line).
     */
    fun title(local: String?, task: Task?): String = when {
        local != null && local != task?.title -> local
        task != null -> task.title
        else -> "Task"
    }

    /** The title field's first caret: a tap's offset in the title, clamped; -1 (focused by a key): the end. */
    fun caret(requested: Int, title: String): Int = if (requested < 0) title.length else requested.coerceAtMost(title.length)

    /** Drop typed titles the task list now agrees with (kept small; the view calls this on each frame). */
    fun settle(local: MutableMap<String, String>, tasks: Map<String, Task>) {
        local.entries.removeAll { (id, t) -> tasks[id]?.title == t }
    }
}

/**
 * The title field over a task line: typing replaces the title in the engine (`replaceRange` in the title), Enter and
 * Backspace on an empty title go to the engine (a new task line below / back to a plain line), as the web. Tab and
 * Shift+Tab nest the line; Backspace at the start of the title takes a nested task one level out.
 */
@Composable
fun TaskTitleField(req: TaskTitleRequest, body: Float, color: Color, accent: Color, onTitle: (String) -> Unit, onKey: (String) -> Unit) {
    val density = LocalDensity.current
    // The caret starts where the title was tapped (one tap, as in the box's text), else at the title's end.
    var value by remember(req.taskId) { mutableStateOf(TextFieldValue(req.title, TextRange(TaskLines.caret(req.caret, req.title)))) }
    val focus = remember(req.taskId) { FocusRequester() }
    LaunchedEffect(req.taskId) { runCatching { focus.requestFocus() } }
    BasicTextField(
        value = value,
        onValueChange = { v ->
            val changed = v.text != value.text
            value = v
            if (changed) onTitle(v.text)
        },
        singleLine = true,
        textStyle = WebType.style(body, 400, 1.7f).copy(color = color),
        cursorBrush = SolidColor(accent),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { onKey("Enter") }),
        modifier = Modifier
            .offset { IntOffset(req.x, req.y) }
            .size(with(density) { req.width.coerceAtLeast(1).toDp() }, with(density) { req.height.coerceAtLeast(1).toDp() })
            .focusRequester(focus)
            .onPreviewKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                when {
                    e.key == Key.Enter || e.key == Key.NumPadEnter -> { onKey("Enter"); true }
                    e.key == Key.Backspace && value.text.isEmpty() -> { onKey("Backspace"); true }
                    // Backspace at the start of a named title: a nested task goes one level out (never deleted).
                    e.key == Key.Backspace && value.selection.collapsed && value.selection.start == 0 -> { onKey("BackspaceAtStart"); true }
                    // Tab / Shift+Tab (a hardware keyboard): one level in under the line above, or out.
                    e.key == Key.Tab -> { onKey(if (e.isShiftPressed) "Shift+Tab" else "Tab"); true }
                    e.key == Key.Escape -> { onKey("Escape"); true }
                    else -> false
                }
            }
            .testTag("task-title-field"),
    )
}
