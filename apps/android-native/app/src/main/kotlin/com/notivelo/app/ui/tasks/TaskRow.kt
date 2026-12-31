package com.notivelo.app.ui.tasks

import com.notivelo.app.ui.UnnamedAvatar
import com.notivelo.app.data.AssigneeState
import com.notivelo.app.data.assigneeOf
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.foundation.layout.width
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Due
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.data.person
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.Avatar
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.page.TaskCircle
import com.notivelo.app.ui.page.toneColor
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tappable
import com.notivelo.core.Task
import com.notivelo.core.TaskChanges

/*
 * A task row (the web's TaskRow.tsx) that acts in place: the tick completes or reopens, the due chip opens the date menu, the flag the
 * priority menu, the avatar the assignee menu, the tags the tag picker, the page link opens the page, a tap on the title edits it right
 * there (Done on the keyboard or leaving the field saves, back or Esc cancels; people who can only view get the sheet). Only empty row
 * space, or the open-details button at the row's right end, opens the task sheet. Unset fields add nothing to the row (the sheet sets
 * them). The small chips keep their web size; Compose widens their touch area to the 48 dp minimum.
 *
 * While rows are being picked (a long-press, or the ⋯ menu's "Select tasks"), the tick becomes a select box and everything on the row is
 * inert: a tap anywhere picks or unpicks the row.
 */

/** Whether you may change [t]: not locked, not a viewer of its workspace, and allowed to edit its page's notebook. */
fun AppState.canEditTask(t: Task): Boolean {
    if (t.locked) return false
    if (preview) return true
    if (workspaces.firstOrNull { it.id == t.workspaceId }?.role == "viewer") return false
    val page = t.pageId ?: return true
    val tree = tree ?: return true
    val section = tree.pages.firstOrNull { it.id == page }?.sectionId ?: return true
    val notebook = tree.sections.firstOrNull { it.id == section }?.notebookId ?: return true
    return canEdit(notebook)
}

object TaskRowRules {
    /** The right-click tag picker is for rows of the open workspace (a row of another one sets its tags in its own workspace). */
    fun tagsOnRightClick(taskWorkspace: String, openWorkspace: String?): Boolean = taskWorkspace.isEmpty() || openWorkspace == null || taskWorkspace == openWorkspace
}

/** A press of the mouse's secondary button (seen before the row's own gestures, and taken from them). */
private fun Modifier.onSecondaryPress(run: () -> Unit): Modifier = pointerInput(Unit) {
    awaitPointerEventScope {
        while (true) {
            val e = awaitPointerEvent(androidx.compose.ui.input.pointer.PointerEventPass.Initial)
            if (e.type == androidx.compose.ui.input.pointer.PointerEventType.Press && e.buttons.isSecondaryPressed) {
                e.changes.forEach { it.consume() }
                run()
            }
        }
    }
}

/** The row's reminder bell (the web's `TaskIndicators`): the task's own reminder time, or one of its reminders, still ahead. */
object RowIndicators {
    fun hasReminder(reminderAt: String?, nextFires: List<String?>, nowMs: Long): Boolean =
        (listOf(reminderAt) + nextFires).any { at -> com.notivelo.app.system.ReminderPlan.parseInstant(at)?.let { it > nowMs } == true }
}

/** A task row: swipes (right: Complete / Reopen; left: Tomorrow), then the row. */
@Composable
fun TaskRow(listed: Task, state: AppState, actions: ShellActions, phone: Boolean, today: java.time.LocalDate) {
    // Ticked a moment ago: the open list still holds it (Linger.kt); the row is the finished task's.
    val task = Linger.drawn(listed, state.lingering)
    var editing by remember(task.id) { mutableStateOf(false) }
    val selecting = state.taskSelectMode || state.selection.isNotEmpty()
    SwipeRow(
        right = SwipeAction(if (task.done) "Reopen" else "Complete", if (task.done) Ic.rotateCw else Ic.check, true) { actions.toggleTask(task.id) },
        left = SwipeAction("Tomorrow", Ic.calendarDays, false) { actions.moveToTomorrow(task.id, today.plusDays(1).toString()) },
        disabled = task.locked || selecting || editing || !state.canEditTask(task),
    ) { TaskRowContent(task, state, actions, phone, today, selecting, editing) { editing = it } }
    LocalLookTaskMenu.current?.takeIf { it.first == task.id }?.let { (_, menu) -> LookOpenMenu(task, state, phone, today, menu) }
}

/** The look scenes: a row's in-place menu to draw open (task id, menu). A popup is another window, which the screenshots don't capture. */
val LocalLookTaskMenu = staticCompositionLocalOf<Pair<String, String>?> { null }

/** The menu as the dropdown draws it (`Menu`: elevated, radius 12, 1 dp border), under the row's meta line, for the look shots. */
@Composable
private fun LookOpenMenu(task: Task, state: AppState, phone: Boolean, today: java.time.LocalDate, menu: String) {
    val p = pal()
    val shape = RoundedCornerShape(12.dp)
    Box(Modifier.fillMaxWidth().padding(start = if (phone) 50.dp else 34.dp, bottom = 8.dp)) {
        Column(
            Modifier.width(248.dp).shadow(8.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                .background(p.bgElevated, shape).border(1.dp, p.border, shape).padding(vertical = 8.dp),
        ) {
            when (menu) {
                "due" -> DueMenuRows(task.dueDate, today, {}, {})
                "priority" -> PriorityMenuRows(task.priority.toInt()) {}
                "assignee" -> AssigneeMenuRows(state, task.assigneeId, task.workspaceId) {}
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TaskRowContent(
    task: Task,
    state: AppState,
    actions: ShellActions,
    phone: Boolean,
    today: java.time.LocalDate,
    selecting: Boolean,
    editing: Boolean,
    setEditing: (Boolean) -> Unit,
) {
    val p = pal()
    val done = task.done
    val priority = task.priority.toInt()
    val pageTitle = task.pageId?.let { id -> state.tree?.pages?.firstOrNull { it.id == id }?.title?.ifEmpty { "Untitled" } ?: state.otherPageTitles[id] }
    val selected = task.id in state.selection
    val canEdit = state.canEditTask(task)
    // In place only when not picking rows; otherwise every part of the row is inert (the row's tap picks).
    val live = !selecting && !task.locked
    val act = live && canEdit
    var open by remember(task.id) { mutableStateOf<String?>(null) }
    val close = { open = null }
    // A pending cut (task model): faded, dashed, until pasted.
    val cut = task.id in state.taskModel.cut
    // Ticked a moment ago and about to leave the list (the web's .task-row.is-lingering).
    val lingers = task.done && task.id in state.lingering
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (lingers) Modifier.alpha(Linger.ALPHA) else Modifier)
            .then(
                if (cut) Modifier.alpha(0.45f).drawBehind {
                    drawRoundRect(
                        p.textMuted, cornerRadius = androidx.compose.ui.geometry.CornerRadius(6.dp.toPx()),
                        style = androidx.compose.ui.graphics.drawscope.Stroke(1.5.dp.toPx(), pathEffect = androidx.compose.ui.graphics.PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 3.dp.toPx()))),
                    )
                } else Modifier,
            )
            .background(if (selected) p.accentSoft else Color.Transparent)
            .drawBehind { drawRect(p.border, Offset(0f, size.height - 1.dp.toPx()), Size(size.width, 1.dp.toPx())) }
            .then(if (editing) Modifier else Modifier.taskRowGestures(task, state, actions))
            // A mouse's right button: the tag picker ("Tags…", task-tag-picker.md), also for a row with no tags yet. Not for viewers,
            // rows being picked, or rows of another workspace than the open one. Touch is unchanged (a long-press picks the row).
            .then(if (act && !editing && TaskRowRules.tagsOnRightClick(task.workspaceId, state.workspaceId)) Modifier.onSecondaryPress { open = "tags" } else Modifier)
            .testTag("task-row-${task.id}")
            .padding(top = if (phone) 12.dp else 13.dp, bottom = if (phone) 12.dp else 13.dp, start = if (phone) 12.dp else 6.dp, end = if (phone) 2.dp else 0.dp),
        horizontalArrangement = Arrangement.spacedBy(if (phone) 16.dp else 10.dp),
    ) {
        // Picking rows: the round tick stays as it is (no select box) and is inert; the row's tap picks, a picked row has the accent wash.
        Box(Modifier.padding(top = 1.dp).testTag(if (selecting && !task.locked) "task-select-${task.id}" else "task-tick-${task.id}").then(if (act) Modifier.tappable { actions.toggleTask(task.id) } else Modifier)) {
            TaskCircle(priority, done, p, if (phone) 22.dp else 18.dp)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(if (phone) 6.dp else 3.dp)) {
            if (editing) {
                TitleField(task, phone, onSave = { title ->
                    setEditing(false)
                    if (title.isNotEmpty() && title != task.title) actions.updateTask(task.id, TaskChanges(title = title.take(1000)))
                }, onCancel = { setEditing(false) })
            } else {
                Text(
                    text = if (task.locked) "Locked task" else task.title.ifEmpty { "Untitled task" },
                    color = if (done || task.title.isEmpty()) p.textMuted else p.text,
                    style = WebType.style(14f, 400, if (phone) 1.45f else 1.4f).copy(textDecoration = if (done) TextDecoration.LineThrough else null),
                    modifier = Modifier.heightIn(min = 19.6.dp).testTag("task-title-${task.id}")
                        .then(if (live) Modifier.tappable { if (canEdit) setEditing(true) else actions.openTask(task.id) } else Modifier),
                )
            }
            val due = Due.words(task.dueDate, task.dueTime, today)
            val team = state.details[task.id]?.teamId?.let { id -> state.teams.firstOrNull { it.id == id } }
            val tags = task.tagIds.mapNotNull { id -> state.tags.firstOrNull { it.id == id } }
            val wsName = if (state.showTaskWorkspace) state.taskInfo[task.id]?.workspaceName?.takeIf { it.isNotEmpty() } ?: state.workspaceNamed(task.workspaceId)?.name else null
            val detail = state.details[task.id]
            val repeats = detail?.recurrence != null
            val checklist = task.checklistTotal?.toInt()?.takeIf { it > 0 }?.let { (task.checklistDone?.toInt() ?: 0) to it }
            val hasNotes = task.description.isNotEmpty()
            val reminder = !done && RowIndicators.hasReminder(detail?.reminderAt, state.reminders[task.id].orEmpty().map { it.nextFireAt }, LocalNow.current.toEpochMilli())
            val loneRepeat = !done && repeats && due == null
            if (due != null || priority < 4 || pageTitle != null || team != null || tags.isNotEmpty() || wsName != null || checklist != null || hasNotes || reminder || loneRepeat) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(if (phone) 9.dp else 6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (due != null) {
                        val tone = toneColor(p, Due.tone(task.dueDate, today))
                        Box {
                            Row(
                                Modifier.height(18.dp).testTag("task-due-${task.id}").then(if (act) Modifier.tappable { open = "due" } else Modifier),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                LIcon(Ic.calendarDays, 13.dp, tone)
                                WText(due, 12f, tone, lineHeight = 1.3f)
                                if (repeats) LIcon(Ic.repeat, 11.dp, tone)
                            }
                            Menu(open == "due", close) {
                                DueMenuRows(task.dueDate, today, { d ->
                                    close()
                                    actions.updateTask(task.id, if (d == null) TaskChanges(clearDueDate = true, clearDueTime = true) else TaskChanges(dueDate = d.toString()))
                                }, { open = "date" })
                            }
                        }
                    }
                    if (priority < 4) {
                        Box {
                            Box(
                                Modifier.height(18.dp).testTag("task-priority-${task.id}").then(if (act) Modifier.tappable { open = "priority" } else Modifier),
                                contentAlignment = Alignment.Center,
                            ) { LIcon(Ic.flagFilled, 13.dp, com.notivelo.app.ui.page.priorityColor(p, priority)) }
                            Menu(open == "priority", close) {
                                PriorityMenuRows(priority) { n ->
                                    close()
                                    actions.updateTask(task.id, TaskChanges(priority = n.toUByte()))
                                }
                            }
                        }
                    }
                    if (team != null) {
                        val c = parseHex(team.color)
                        Row(Modifier.height(18.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            LIcon(Ic.usersRound, 13.dp, c)
                            WText(TaskEdit.teamLabel(team, state.teams), 12f, c, lineHeight = 1.3f)
                        }
                    }
                    if (tags.isNotEmpty()) {
                        Row(
                            Modifier.heightIn(min = 18.dp).testTag("task-tags-${task.id}").then(if (act) Modifier.tappable { open = "tags" } else Modifier),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (phone) 9.dp else 6.dp),
                        ) {
                            for (tag in tags) {
                                Row(Modifier.height(18.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Box(Modifier.size(7.dp).background(parseHex(tag.color), CircleShape))
                                    WText(tag.name, 12f, p.textMuted, lineHeight = 1.3f)
                                }
                            }
                        }
                    }
                    // The web's checklist chip, description icon and TaskIndicators (repeat without a date, a pending reminder).
                    if (checklist != null) {
                        val c = if (checklist.first == checklist.second) p.accent else p.textMuted
                        Row(Modifier.height(18.dp).testTag("task-checklist-${task.id}"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            LIcon(Ic.squareCheck, 12.dp, c)
                            WText("${checklist.first}/${checklist.second}", 12f, c, lineHeight = 1.3f)
                        }
                    }
                    if (hasNotes) Box(Modifier.height(18.dp).testTag("task-notes-${task.id}"), contentAlignment = Alignment.Center) { LIcon(Ic.textAlignStart, 13.dp, p.textMuted) }
                    if (loneRepeat) Box(Modifier.height(18.dp).testTag("task-repeat-${task.id}"), contentAlignment = Alignment.Center) { LIcon(Ic.repeat, 12.dp, p.textMuted) }
                    if (reminder) Box(Modifier.height(18.dp).testTag("task-reminder-${task.id}"), contentAlignment = Alignment.Center) { LIcon(Ic.bell, 12.dp, p.textMuted) }
                    if (wsName != null) WorkspaceTag(wsName)
                    if (pageTitle != null) {
                        Row(
                            Modifier.heightIn(min = 18.dp).testTag("task-page-${task.id}").then(if (live && task.pageId != null) Modifier.tappable { actions.openPage(task.pageId!!) } else Modifier),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            LIcon(Ic.fileText, 13.dp, p.textMuted)
                            WText(pageTitle, 12f, p.textMuted, lineHeight = 1.3f, maxLines = if (phone) 2 else 1)
                        }
                    }
                }
            }
        }
        val assignee = state.assigneeOf(task)
        if (assignee != AssigneeState.Unassigned) {
            Box {
                Box(Modifier.testTag("task-assignee-${task.id}").then(if (act) Modifier.tappable { open = "assignee" } else Modifier)) {
                    if (assignee is AssigneeState.Named) Avatar(assignee.user, 20.dp) else UnnamedAvatar(p, 20.dp)
                }
                Menu(open == "assignee", close) {
                    AssigneeMenuRows(state, task.assigneeId, task.workspaceId) { id ->
                        close()
                        actions.updateTask(task.id, if (id == null) TaskChanges(clearAssignee = true) else TaskChanges(assigneeId = id))
                    }
                }
            }
        }
        // Open details: always there (a touch screen has no hover), the explicit way to the sheet besides empty row space.
        if (!task.locked) {
            Box(
                Modifier.size(width = 24.dp, height = 20.dp).testTag("task-open-${task.id}").then(if (!selecting) Modifier.tappable { actions.openTask(task.id) } else Modifier),
                contentAlignment = Alignment.Center,
            ) { LIcon(Ic.chevronRight, 16.dp, p.textMuted) }
        }
    }
    when (open) {
        "date" -> DuePicker(task.dueDate, today, { d ->
            close()
            actions.updateTask(task.id, if (d == null) TaskChanges(clearDueDate = true, clearDueTime = true) else TaskChanges(dueDate = d.toString()))
        }, close)
        "tags" -> TagPicker(state, task.tagIds, { ids -> actions.updateTask(task.id, TaskChanges(tagIds = ids)) }, close, { name -> actions.createTag(task.id, name) }, task.workspaceId)
    }
}

/**
 * The title, edited in place: the keyboard's Done (or Enter) and leaving the field save, back and Esc put it back. A line break typed or
 * pasted saves too (titles are one line).
 */
@Composable
private fun TitleField(task: Task, phone: Boolean, onSave: (String) -> Unit, onCancel: () -> Unit) {
    val p = pal()
    var value by remember { mutableStateOf(TextFieldValue(task.title, TextRange(task.title.length))) }
    val focus = remember { FocusRequester() }
    var closed by remember { mutableStateOf(false) }
    var hadFocus by remember { mutableStateOf(false) }
    fun save() {
        if (closed) return
        closed = true
        onSave(value.text.replace('\n', ' ').trim())
    }
    fun cancel() {
        if (closed) return
        closed = true
        onCancel()
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
    if (LocalOnBackPressedDispatcherOwner.current != null) BackHandler { cancel() }
    val shape = RoundedCornerShape(6.dp)
    BasicTextField(
        value = value,
        onValueChange = { v ->
            if ('\n' in v.text) {
                value = v.copy(text = v.text.replace("\n", ""))
                save()
            } else value = v
        },
        textStyle = WebType.style(14f, 400, if (phone) 1.45f else 1.4f).copy(color = p.text),
        cursorBrush = SolidColor(p.accent),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { save() }),
        modifier = Modifier.fillMaxWidth().testTag("task-title-input-${task.id}")
            .focusRequester(focus)
            .onFocusChanged { if (it.isFocused) hadFocus = true else if (hadFocus) save() }
            .onPreviewKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                when (e.key) {
                    Key.Escape -> { cancel(); true }
                    Key.Enter, Key.NumPadEnter -> { save(); true }
                    else -> false
                }
            }
            .background(p.bg, shape).border(1.dp, p.accent, shape).padding(horizontal = 6.dp, vertical = 2.dp),
    )
}
