package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.ui.tappable
import com.notivelo.app.ui.tasks.TagPicker
import com.notivelo.core.LineTagChip
import com.notivelo.core.LineTags
import com.notivelo.core.Task
import com.notivelo.core.TaskChanges
import com.notivelo.core.TaskTag

// Task tags on a task line on a page (docs/design/task-tags-on-pages.md; the web's TaskLineTags, Apple's BoxRender.tagsItem,
// Windows' BoxTextView.TagPills): after the assignee, the first three tags as tinted pills, then a neutral "+N". Tablets only
// (the web hides them on a phone, with the priority and the assignee).

/** Which pills a task line shows: the core's `task_line_tags`; the same rule here where the core's library is not loaded (JVM tests, the look scenes). */
internal object LineTagRules {
    const val MAX = 3

    /** A name is cut at this width, the group at [GROUP_MAX] (the web's `.task-line-tags`). */
    const val PILL_MAX = 90f
    const val GROUP_MAX = 260f

    fun of(tagIds: List<String>, tags: List<TaskTag>): LineTags {
        if (tagIds.isEmpty() || tags.isEmpty()) return LineTags(emptyList(), 0u, "")
        return runCatching { com.notivelo.core.taskLineTags(tagIds, tags) }.getOrElse { plain(tagIds, tags) }
    }

    /** The task's order; an id with no tag (just deleted) is skipped and not counted. */
    fun plain(tagIds: List<String>, tags: List<TaskTag>): LineTags {
        val own = tagIds.mapNotNull { id -> tags.firstOrNull { it.id == id } }
        return LineTags(
            shown = own.take(MAX).map { LineTagChip(it.id, it.name, it.color) },
            more = (own.size - MAX).coerceAtLeast(0).toUInt(),
            title = own.joinToString(", ") { it.name },
        )
    }

    /** The pill labels in order: the names, then "+N". */
    fun labels(t: LineTags): List<String> = t.shown.map { it.name } + (if (t.more > 0u) listOf("+${t.more}") else emptyList())

    /** The room the pills take in the line (dp, an estimate at 11.5 sp), so the line knows what else fits; 0: no pills. */
    fun width(t: LineTags): Float {
        val labels = labels(t)
        if (labels.isEmpty()) return 0f
        return (labels.sumOf { minOf(PILL_MAX, it.length * 6.3f + 12f).toDouble() }.toFloat() + (labels.size - 1) * 4f).coerceAtMost(GROUP_MAX)
    }

    /** [tint] at [share] over [base] (the web's `color-mix`). */
    fun mix(tint: Color, share: Float, base: Color) = Color(
        red = tint.red * share + base.red * (1 - share),
        green = tint.green * share + base.green * (1 - share),
        blue = tint.blue * share + base.blue * (1 - share),
        alpha = 1f,
    )
}

/**
 * The pills. A tap opens the tag picker for the task where it may be changed ([canChange]); read-only they are plain.
 * Pill: 18 tall, 6 side padding, fully rounded, 11.5 medium; text 70 % tag colour over the text colour, on 16 % tag colour.
 */
@Composable
internal fun TaskLineTagPills(task: Task, tags: LineTags, env: PageEnv, actions: ShellActions, canChange: Boolean) {
    val p = env.palette
    val state = LocalTaskMenuState.current
    var open by remember(task.id) { mutableStateOf(false) }
    val label = stringResource(R.string.taskLine_tags, tags.title)
    Row(
        Modifier.widthIn(max = LineTagRules.GROUP_MAX.dp).testTag("task-line-tags-${task.id}")
            .semantics { contentDescription = label }
            .then(if (canChange && state != null) Modifier.tappable { open = true } else Modifier),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (c in tags.shown) {
            val tint = parseHex(c.color)
            Pill(c.name, LineTagRules.mix(tint, 0.7f, p.text), tint.copy(alpha = 0.16f))
        }
        if (tags.more > 0u) Pill("+${tags.more}", p.textMuted, p.textMuted.copy(alpha = 0.14f))
    }
    if (open && state != null) {
        // The newest copy of the task: the picker stays open while tags are ticked.
        val now = state.tasks.firstOrNull { it.id == task.id } ?: task
        TagPicker(
            state, now.tagIds,
            { ids -> actions.updateTask(task.id, TaskChanges(tagIds = ids)) },
            { open = false },
            { name -> actions.createTag(task.id, name) },
            task.workspaceId,
        )
    }
}

@Composable
private fun Pill(label: String, ink: Color, fill: Color) {
    Box(
        Modifier.height(18.dp).widthIn(max = LineTagRules.PILL_MAX.dp).background(fill, RoundedCornerShape(9.dp)).padding(horizontal = 6.dp),
        contentAlignment = Alignment.Center,
    ) { WText(label, 11.5f, ink, weight = 500, lineHeight = 1f, maxLines = 1) }
}
