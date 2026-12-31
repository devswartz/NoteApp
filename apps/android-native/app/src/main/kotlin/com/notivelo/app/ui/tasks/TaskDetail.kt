package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.notivelo.app.R
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.window.Dialog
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
import com.notivelo.app.ui.UnnamedAvatar
import com.notivelo.app.data.AssigneeState
import com.notivelo.app.data.assigneeOf
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.page.TaskCircle
import com.notivelo.app.ui.page.priorityColor
import com.notivelo.app.ui.page.toneColor
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.tappable
import com.notivelo.core.TaskChanges

/** What a property row opens. */
private enum class Picking { Assignee, Team, Tags, Due, Time, Priority, Repeat, RepeatCustom, Reminder, Audience, Move, Parent }

/**
 * A task's detail (the web's task sheet): the head with the page it is on, Delete and Close, the title with its circle, the
 * property rows (assignee, team, tags, due date, time, priority, repeat, reminders), the details, subtasks. Everything but the
 * reminders is editable: the title and details are text fields saved when they lose focus, the rows open a picker, the trash
 * button asks first. Team, tags and the repeat rule come from the task's full record (`state.details`); who an assignee is
 * comes from `state.members`.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TaskDetailContent(state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier) {
    val p = pal()
    val task = state.tasks.firstOrNull { it.id == state.taskDetailId } ?: return
    val detail = state.details[task.id]
    val today = LocalToday.current
    val pageTitle = task.pageId?.let { id -> state.tree?.pages?.firstOrNull { it.id == id }?.title ?: state.otherPageTitles[id] }
    val subtasks = state.tasks.filter { it.parentId == task.id }
    val priority = task.priority.toInt()
    val team = detail?.teamId?.let { id -> state.teams.firstOrNull { it.id == id } }
    val tags = task.tagIds.mapNotNull { id -> state.tags.firstOrNull { it.id == id } }
    val assignee = state.assigneeOf(task)
    val focus = LocalFocusManager.current
    var picking by remember(task.id) {
        mutableStateOf<Picking?>(when (TaskFocus.picker) { "due" -> Picking.Due; "assignee" -> Picking.Assignee; else -> null }.also { TaskFocus.picker = null })
    }
    var confirmDelete by remember(task.id) { mutableStateOf(false) }
    var title by remember(task.id, task.title) { mutableStateOf(task.title) }
    var description by remember(task.id, task.description) { mutableStateOf(task.description) }
    var subtask by remember(task.id) { mutableStateOf("") }
    val fs = if (phone) 16f else 13f
    val canEdit = state.canEditTask(task)
    fun edit(c: TaskChanges) {
        picking = null
        actions.updateTask(task.id, c)
    }
    // Viewers see the task as it is (TaskDetail.tsx `canEdit`): no pickers, no Delete, the title and details read-only.
    fun pick(k: Picking): (() -> Unit)? = if (canEdit) ({ picking = k }) else null
    fun saveTitle() {
        val t = title.trim()
        if (t.isEmpty()) title = task.title else if (t != task.title) actions.updateTask(task.id, TaskChanges(title = t))
    }
    Column(modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().height(52.dp)
                .drawBehind { drawRect(p.border, Offset(0f, size.height - 1.dp.toPx()), Size(size.width, 1.dp.toPx())) }
                .padding(start = 24.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            WText(if (task.pageId != null) "On “${pageTitle ?: "a page"}”" else "Standalone task", if (phone) 14.5f else 13f, p.text2, Modifier.weight(1f), lineHeight = 1.3f)
            val deleteLabel = stringResource(R.string.taskDetail_delete)
            val closeLabel = stringResource(R.string.common_close)
            if (canEdit) {
                // No question, as on the web's task panel: the task goes to the Trash at once and the toast has Undo. Without the task
                // model (an older server) there is no Undo, so that path still asks first.
                val deleteNow: () -> Unit = {
                    if (state.taskModel.supported) {
                        actions.openTask(null)
                        actions.taskModel.trash(listOf(task.id))
                    } else {
                        confirmDelete = true
                    }
                }
                Box(Modifier.size(40.dp).tappable(onClick = deleteNow).semantics { contentDescription = deleteLabel }, contentAlignment = Alignment.Center) {
                    LIcon(Ic.trash, 18.dp, p.text2)
                }
            }
            Box(Modifier.size(40.dp).tappable { actions.openTask(null) }.semantics { contentDescription = closeLabel }, contentAlignment = Alignment.Center) {
                LIcon(Ic.x, 20.dp, p.text2)
            }
        }
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = if (phone) 16.dp else 24.dp),
        ) {
            Row(Modifier.padding(top = if (phone) 24.dp else 20.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Box(Modifier.tappable { actions.toggleTask(task.id) }) { TaskCircle(priority, task.done, p, if (phone) 22.dp else 18.dp) }
                BasicTextField(
                    value = title, onValueChange = { title = it }, readOnly = !canEdit,
                    textStyle = WebType.style(if (phone) 22f else 17f, 650, 1.3f, -0.01f).copy(
                        color = if (task.done) p.textMuted else p.text, textDecoration = if (task.done) TextDecoration.LineThrough else null,
                    ),
                    cursorBrush = SolidColor(p.accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { saveTitle(); focus.clearFocus() }),
                    modifier = Modifier.weight(1f).onFocusChanged { if (!it.isFocused) saveTitle() },
                )
            }
            Spacer(Modifier.height(if (phone) 12.dp else 8.dp))
            Prop(Ic.user, "Assignee", phone, pick(Picking.Assignee)) {
                when (assignee) {
                    is AssigneeState.Named -> {
                        Avatar(assignee.user, if (phone) 20.dp else 18.dp)
                        WText(assignee.user.name, fs, p.text, lineHeight = 1.3f)
                    }
                    AssigneeState.SomeoneElse -> {
                        UnnamedAvatar(p, if (phone) 20.dp else 18.dp)
                        WText(androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.taskRow_someoneElse), fs, p.text, lineHeight = 1.3f)
                    }
                    AssigneeState.Unassigned -> WText("Unassigned", fs, p.textMuted, lineHeight = 1.3f)
                }
            }
            Prop(Ic.usersRound, "Team", phone, pick(Picking.Team)) {
                if (team != null) {
                    Box(Modifier.size(9.dp).background(parseHex(team.color), CircleShape))
                    WText(TaskEdit.teamLabel(team, state.teams), fs, p.text, lineHeight = 1.3f)
                } else {
                    WText("No team", fs, p.textMuted, lineHeight = 1.3f)
                }
            }
            // Unified workspaces: a standalone task's workspace and who sees it (a task on a page follows the page).
            if (state.workspaces.size > 1) {
                Prop(Ic.buildingComplex, "Workspace", phone, null) {
                    WText(state.taskInfo[task.id]?.workspaceName?.takeIf { it.isNotEmpty() } ?: state.workspaceNamed(task.workspaceId)?.name ?: "", fs, p.text, lineHeight = 1.3f)
                }
            }
            // The web's showAudience / canSetAudience: a task with no page and no parent; its creator or a workspace admin changes it.
            if (task.pageId == null && task.parentId == null) {
                val audience = state.taskInfo[task.id]?.audience ?: com.notivelo.core.TaskAudience.WORKSPACE
                val wsRole = state.workspaces.firstOrNull { it.id == task.workspaceId }?.role
                val canSetAudience = canEdit && (state.preview || (detail != null && detail.createdBy == state.user?.id) || wsRole == "owner" || wsRole == "admin")
                Box {
                    Prop(Ic.eye, "Who sees it", phone, if (canSetAudience) ({ picking = Picking.Audience }) else null) {
                        val label = when (audience) {
                            com.notivelo.core.TaskAudience.PRIVATE -> "Only creator and assignee"
                            com.notivelo.core.TaskAudience.TEAM -> team?.let { "Team: " + it.name } ?: "A Team"
                            com.notivelo.core.TaskAudience.WORKSPACE -> "Everyone in " + (state.workspaceNamed(task.workspaceId)?.name ?: "the workspace")
                        }
                        WText(label, fs, p.text, lineHeight = 1.3f)
                    }
                    com.notivelo.app.ui.tablet.Menu(picking == Picking.Audience, { picking = null }) {
                        com.notivelo.app.ui.tablet.MenuRow("Only creator and assignee", audience == com.notivelo.core.TaskAudience.PRIVATE) {
                            picking = null
                            actions.setTaskAudience(task.id, com.notivelo.core.TaskAudience.PRIVATE, null)
                        }
                        if (team != null) com.notivelo.app.ui.tablet.MenuRow("Team: " + team.name, audience == com.notivelo.core.TaskAudience.TEAM) {
                            picking = null
                            actions.setTaskAudience(task.id, com.notivelo.core.TaskAudience.TEAM, team.id)
                        }
                        com.notivelo.app.ui.tablet.MenuRow("Everyone in " + (state.workspaceNamed(task.workspaceId)?.name ?: "the workspace"), audience == com.notivelo.core.TaskAudience.WORKSPACE) {
                            picking = null
                            actions.setTaskAudience(task.id, com.notivelo.core.TaskAudience.WORKSPACE, null)
                        }
                    }
                }
            }
            Prop(Ic.tag, "Tags", phone, pick(Picking.Tags)) {
                if (tags.isEmpty()) {
                    WText("No tags", fs, p.textMuted, lineHeight = 1.3f)
                } else {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        for (t in tags) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Box(Modifier.size(8.dp).background(parseHex(t.color), CircleShape))
                                WText(t.name, fs, p.text, lineHeight = 1.3f)
                            }
                        }
                    }
                }
            }
            Prop(Ic.calendarDays, "Due date", phone, pick(Picking.Due)) {
                val words = Due.words(task.dueDate, null, today)
                WText(words ?: "No date", fs, if (words == null) p.textMuted else toneColor(p, Due.tone(task.dueDate, today)), lineHeight = 1.3f)
            }
            Prop(Ic.clock, "Time", phone, pick(Picking.Time)) {
                WText(Due.time(task.dueTime) ?: "--:-- --", fs, if (task.dueTime == null) p.textMuted else p.text, lineHeight = 1.3f)
                Spacer(Modifier.width(24.dp))
                LIcon(Ic.clock, 14.dp, p.text)
            }
            Prop(Ic.flag, "Priority", phone, pick(Picking.Priority)) {
                if (priority < 4) {
                    LIcon(Ic.flagFilled, 14.dp, priorityColor(p, priority))
                    WText("Priority $priority", fs, p.text, lineHeight = 1.3f)
                } else {
                    WText("No priority", fs, p.textMuted, lineHeight = 1.3f)
                }
            }
            Prop(Ic.repeat, "Repeat", phone, pick(Picking.Repeat)) {
                WText(repeatLabel(detail?.recurrence, task.dueDate), fs, if (detail?.recurrence == null) p.textMuted else p.text, lineHeight = 1.3f)
            }
            androidx.compose.runtime.LaunchedEffect(task.id) { actions.loadReminders(task.id) }
            for (r in state.reminders[task.id].orEmpty()) {
                Prop(Ic.bell, "Reminder", phone, null) {
                    WText(ReminderWords.describe(r), fs, p.text, lineHeight = 1.3f)
                    Box(Modifier.size(32.dp).tappable { actions.deleteReminder(task.id, r.id) }, contentAlignment = Alignment.Center) { LIcon(Ic.x, 14.dp, p.text2) }
                }
            }
            Prop(Ic.bell, "Reminders", phone, { picking = Picking.Reminder }) {
                LIcon(Ic.plus, 14.dp, p.text2)
                WText("Add reminder", if (phone) 15f else 13f, p.text2, weight = 600, lineHeight = 1.3f)
            }
            val shape = RoundedCornerShape(8.dp)
            BasicTextField(
                value = description, onValueChange = { description = it }, readOnly = !canEdit,
                textStyle = WebType.style(fs, 400, 1.5f).copy(color = p.text),
                cursorBrush = SolidColor(p.accent),
                modifier = Modifier.padding(top = 18.dp).fillMaxWidth().heightIn(min = 120.dp).background(p.bgSubtle, shape).border(1.dp, p.border, shape)
                    .onFocusChanged { if (!it.isFocused && description != task.description) actions.updateTask(task.id, TaskChanges(description = description)) }
                    .padding(13.dp),
                decorationBox = { inner ->
                    Box {
                        if (description.isEmpty()) WText("Add details…", fs, p.textMuted, lineHeight = 1.5f)
                        inner()
                    }
                },
            )
            // Where the task lives (the web's `detail-place`, task-model §4; Mac audit 64): one placement, changed in one step with Undo.
            if (canEdit && state.taskModel.supported && !state.preview) {
                PlaceRow(task, phone, actions, onMove = { picking = Picking.Move }, onParent = { picking = Picking.Parent })
            }
            Row(Modifier.padding(top = 18.dp, bottom = 6.dp).height(32.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                LIcon(Ic.listChecks, 16.dp, p.text2)
                WText("Subtasks", if (phone) 14.5f else 13f, p.text2, weight = 600, lineHeight = 1.3f)
            }
            for (s in subtasks) {
                Row(Modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.tappable { actions.toggleTask(s.id) }) { TaskCircle(s.priority.toInt(), s.done, p, 16.dp) }
                    WText(s.title, if (phone) 15f else 13f, if (s.done) p.textMuted else p.text, strike = s.done, lineHeight = 1.3f)
                }
            }
            // Viewers don't get the add field (the web's Subtasks).
            if (canEdit) Row(Modifier.padding(vertical = 8.dp, horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                LIcon(Ic.plus, 16.dp, p.textMuted)
                BasicTextField(
                    value = subtask, onValueChange = { subtask = it }, singleLine = true,
                    textStyle = WebType.style(fs, 400, 1.3f).copy(color = p.text),
                    cursorBrush = SolidColor(p.accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = {
                        if (subtask.isNotBlank()) actions.addSubtask(task.id, subtask)
                        subtask = ""
                        focus.clearFocus()
                    }),
                    modifier = Modifier.weight(1f),
                    decorationBox = { inner ->
                        Box {
                            if (subtask.isEmpty()) WText("Add a subtask…", fs, p.textMuted, lineHeight = 1.3f)
                            inner()
                        }
                    },
                )
            }
            WText(
                "Created by ${state.person(detail?.createdBy)?.name ?: state.user?.name ?: "you"} · ${relativeTime(task.createdAt, LocalNow.current)}",
                if (phone) 14.5f else 12f, p.textMuted, Modifier.padding(top = 28.dp, bottom = 24.dp), lineHeight = 1.3f,
            )
        }
    }
    when (picking) {
        Picking.Assignee -> AssigneePicker(state, task.assigneeId, { id -> edit(if (id == null) TaskChanges(clearAssignee = true) else TaskChanges(assigneeId = id)) }, { picking = null }, task.workspaceId)
        Picking.Team -> TeamPicker(state.teamsIn(task.workspaceId), detail?.teamId, { id -> edit(if (id == null) TaskChanges(clearTeam = true) else TaskChanges(teamId = id)) }, { picking = null })
        Picking.Tags -> TagPicker(state, task.tagIds, { ids -> actions.updateTask(task.id, TaskChanges(tagIds = ids)) }, { picking = null }, { name -> actions.createTag(task.id, name) }, task.workspaceId)
        Picking.Reminder -> ReminderPicker(task.dueDate != null, { minutes ->
            picking = null
            actions.addReminder(task.id, minutes)
        }) { picking = null }
        Picking.Due -> DuePicker(task.dueDate, today, { d -> edit(if (d == null) TaskChanges(clearDueDate = true, clearDueTime = true) else TaskChanges(dueDate = d.toString())) }, { picking = null })
        Picking.Time -> TimePicker(task.dueTime, { t -> edit(if (t == null) TaskChanges(clearDueTime = true) else TaskChanges(dueTime = t)) }, { picking = null })
        Picking.Priority -> PriorityPicker(priority, { n -> edit(TaskChanges(priority = n.toUByte())) }, { picking = null })
        Picking.Repeat -> RepeatPicker(detail?.recurrence, { rule -> edit(if (rule == null) TaskChanges(clearRecurrence = true) else TaskChanges(recurrence = rule)) }, { picking = null }, onCustom = { picking = Picking.RepeatCustom })
        Picking.RepeatCustom -> RepeatEditor(
            detail?.recurrence, repeatPreviewStart(task.dueDate, today),
            { rule, start -> runCatching { com.notivelo.core.previewOccurrences(rule, start, 4u) }.getOrDefault(emptyList()) },
            { rule -> edit(TaskChanges(recurrence = rule)) }, { picking = null },
        )
        Picking.Audience -> {}
        Picking.Move -> com.notivelo.app.ui.page.TaskMovePicker(state, task.pageId) { page ->
            picking = null
            if (page != null) actions.taskModel.moveToPage(listOf(task.id), page)
        }
        Picking.Parent -> TaskParentPicker(state, task) { parent ->
            picking = null
            val top = parent?.let { it.parentId ?: it.id }
            if (top != null && top != task.id) actions.taskModel.makeSubtasks(listOf(task.id), top)
        }
        null -> {}
    }
    if (confirmDelete) {
        PickerDialog("Delete this task?", { confirmDelete = false }) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                WText(
                    "“${task.title}”" + if (subtasks.isNotEmpty()) " and its ${subtasks.size} subtask" + (if (subtasks.size > 1) "s" else "") + " will be moved to the Trash." else " will be moved to the Trash.",
                    14f, p.text2, lineHeight = 1.45f, maxLines = 5,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Spacer(Modifier.weight(1f))
                    PickerButton("Cancel", false) { confirmDelete = false }
                    PickerButton("Delete", true) { confirmDelete = false; actions.deleteTask(task.id) }
                }
            }
        }
    }
}

@Composable
private fun Prop(icon: Int, label: String, phone: Boolean, onClick: (() -> Unit)?, value: @Composable () -> Unit) {
    val p = pal()
    Row(
        Modifier.fillMaxWidth().height(46.dp).then(if (onClick != null) Modifier.tappable(onClick) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(Modifier.width(if (phone) 110.dp else 120.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            LIcon(icon, if (phone) 18.dp else 15.dp, p.text2)
            WText(label, if (phone) 15f else 12.5f, p.text2, lineHeight = 1.3f)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) { value() }
    }
}

/** The placement row: Place on page… / Move to page…, Break free from page, Promote to a task or Make subtask of…. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PlaceRow(task: com.notivelo.core.Task, phone: Boolean, actions: ShellActions, onMove: () -> Unit, onParent: () -> Unit) {
    FlowRow(Modifier.padding(top = 12.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (task.pageId == null && task.parentId == null) PlaceButton(Ic.folderInput, stringResource(R.string.taskDetail_placeOnPage), phone, "task-place-on-page", onMove)
        if (task.pageId != null) PlaceButton(Ic.folderInput, stringResource(R.string.taskDetail_moveToPage), phone, "task-move-to-page", onMove)
        if (task.pageId != null || task.parentId != null) {
            PlaceButton(Ic.link2Off, stringResource(R.string.taskDetail_breakFree), phone, "task-break-free", hint = stringResource(R.string.taskDetail_breakFreeHint)) {
                actions.taskModel.detach(listOf(task.id))
            }
        }
        if (task.parentId != null) {
            PlaceButton(Ic.listIndentDecrease, stringResource(R.string.taskDetail_promote), phone, "task-promote") { actions.taskModel.promote(listOf(task.id)) }
        } else {
            PlaceButton(Ic.listIndentIncrease, stringResource(R.string.taskBulk_makeSubtaskOf), phone, "task-make-subtask", onParent)
        }
    }
}

@Composable
private fun PlaceButton(icon: Int, title: String, phone: Boolean, tag: String, onClick: () -> Unit) = PlaceButton(icon, title, phone, tag, null, onClick)

@Composable
private fun PlaceButton(icon: Int, title: String, phone: Boolean, tag: String, hint: String?, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier.height(if (phone) 36.dp else 28.dp).tappable(onClick).padding(horizontal = 8.dp)
            .semantics { contentDescription = if (hint != null) "$title. $hint" else title }
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        LIcon(icon, 14.dp, p.text2)
        WText(title, 12.5f, p.text2, weight = 500, lineHeight = 1.3f)
    }
}

/** "Make subtask of…": the open tasks of the task's workspace (not itself or its subtasks), with a search; null when closed. */
@Composable
private fun TaskParentPicker(state: AppState, task: com.notivelo.core.Task, done: (com.notivelo.core.Task?) -> Unit) {
    val choices = remember(state.tasks, task.id) {
        state.tasks.filter { !it.done && !it.locked && it.id != task.id && it.parentId != task.id && it.workspaceId == task.workspaceId }
    }
    TaskParentPicker(choices, done)
}

/** The "Make subtask of…" list over [choices], with a search (the task's own sheet, and the select bar's More for the picked tasks). */
@Composable
internal fun TaskParentPicker(choices: List<com.notivelo.core.Task>, done: (com.notivelo.core.Task?) -> Unit) {
    val p = pal()
    var query by remember { mutableStateOf("") }
    val q = query.trim().lowercase()
    val shown = if (q.isEmpty()) choices else choices.filter { it.title.lowercase().contains(q) }
    PickerDialog(stringResource(R.string.taskBulk_makeSubtaskOf), { done(null) }) {
        val shape = RoundedCornerShape(8.dp)
        Box(
            Modifier.padding(horizontal = 16.dp, vertical = 4.dp).fillMaxWidth().height(34.dp).background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(horizontal = 10.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (query.isEmpty()) WText("Search tasks", 14f, p.textPlaceholder, lineHeight = 1.2f)
            BasicTextField(
                value = query, onValueChange = { query = it }, singleLine = true,
                textStyle = WebType.style(14f, 400, 1.2f).copy(color = p.text),
                cursorBrush = SolidColor(p.accent),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        for (t in shown.take(200)) {
            Row(Modifier.fillMaxWidth().tappable { done(t) }.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                TaskCircle(t.priority.toInt(), t.done, p, 16.dp)
                WText(t.title.ifEmpty { "Untitled task" }, 14f, p.text, lineHeight = 1.3f)
            }
        }
        if (shown.isEmpty()) WText("No tasks", 13.5f, p.textMuted, Modifier.padding(16.dp), lineHeight = 1.3f)
    }
}
