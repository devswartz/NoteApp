package com.notivelo.app.ui.tasks

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Due
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskBuckets
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.data.TaskList
import com.notivelo.app.data.person
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.Avatar
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.page.TaskCircle
import com.notivelo.app.ui.page.toneColor
import com.notivelo.app.ui.tappable
import com.notivelo.core.Task
import java.time.ZoneId

/**
 * The buckets for the state's tasks, as of the screen's "today": the selected workspaces' tasks (the Tasks panel's counts follow the
 * workspace filter; the app-wide badge counts every workspace).
 */
@Composable
fun rememberBuckets(state: AppState): TaskBuckets {
    val today = LocalToday.current
    return remember(state.tasks, state.details, state.user, today, state.taskWorkspaces) {
        val chips = state.taskWorkspaces
        TaskBuckets(if (chips.isEmpty()) state.tasks else state.tasks.filter { it.workspaceId in chips }, state.user?.id, today) { state.details[it.id]?.createdBy }
    }
}

/** The clock's zone (the look scenes': UTC). */
internal fun AppState.zone(): ZoneId = if (preview) ZoneId.of("UTC") else ZoneId.systemDefault()

/** What the view on screen shows (ViewContents.kt), in its manual order when it is sorted so. */
@Composable
internal fun rememberViewContents(state: AppState, ctx: TaskContext, order: TaskOrder): ViewContents =
    remember(state.tasks, state.taskView, ctx, state.taskList, state.everyone, order.sort, order.order, state.taskModel.supported, state.lingering) {
        ViewContents.of(
            state.tasks, state.taskList, state.taskView.copy(sort = order.sort), ctx, state.zone(), state.everyone, order.order,
            fold = state.taskModel.supported, lingering = state.lingering,
        )
    }

/** Today, My Tasks, Upcoming and All tasks (LOOK.md 4.10; the Apple app's `TasksScreen`). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TasksScreen(state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier, onNotYet: (String) -> Unit) {
    val p = pal()
    // Calendar inside Tasks: the same view (base, workspaces, filters, search) on a month or week grid.
    if (state.tasksCalendar) {
        com.notivelo.app.ui.calendar.CalendarScreen(state, actions, phone, modifier) {
            TasksHead(state, actions, phone)
            if (phone) TaskFilterBar(state, actions, Modifier.padding(top = 16.dp)) else TaskFilterLine(state, actions, Modifier.padding(top = 12.dp))
        }
        return
    }
    val list = state.taskList
    val buckets = rememberBuckets(state)
    val ctx = taskContext(state)
    val view = state.taskView
    val today = LocalToday.current
    // Manual order (ManualOrder.kt): the groups stay; within each the rows follow the order.
    val order = rememberTaskOrder(state, actions)
    val contents = rememberViewContents(state, ctx, order)
    val narrowed = view.q.isNotBlank() || ViewContents.conditions(view, list, state.everyone).activeFilters.isNotEmpty()
    // Today by date keeps today's group (with "Add task") while only overdue tasks are left.
    val groups = remember(contents, list, view.group, today) {
        val b = contents.blocks
        if (list != TaskList.Today || view.group != TaskGrouping.Due || b.isEmpty() || b.any { it.date == today.toString() }) b
        else b + TaskBlock(today.toString(), "Today · " + Due.fmt(today, "EEE d MMM"), false, today.toString(), true, emptyList())
    }
    // "Completed · N" under the list: closed each time a view opens.
    var doneOpen by rememberSaveable(list, state.openViewId) { mutableStateOf(false) }
    // The finished rows on screen: a page of them, then "Load more" (every row of a busy month at once would hold the phone up).
    var doneLimit by rememberSaveable(list, state.openViewId) { mutableStateOf(ViewContents.COMPLETED_PAGE) }
    // The task model: ask once whether the server has it (Move, Break free, Cut, Copy, subtask folding).
    LaunchedEffect(Unit) { actions.taskModel.check() }
    // The rows this view shows (the select bar's Select all and All).
    val visible = remember(contents, view.status, doneOpen, doneLimit) {
        contents.ids + (if (view.status == TaskStatusFilter.Open && !doneOpen) emptyList() else contents.completed.orEmpty().take(doneLimit).map { it.id })
    }
    // "Select tasks" mode and picked rows: back ends them (Done on the bar too).
    if (LocalOnBackPressedDispatcherOwner.current != null) {
        BackHandler(enabled = state.taskSelectMode || state.selection.isNotEmpty()) { actions.endTaskSelect() }
    }
    // The M key's "Move to page" for the picked rows (or the focused one).
    TaskFocus.moving?.let { moving ->
        com.notivelo.app.ui.page.TaskMovePicker(state, null) { page ->
            TaskFocus.moving = null
            if (page != null) {
                actions.clearSelection()
                actions.taskModel.moveToPage(moving, page)
            }
        }
    }
    val keyGroups = groups.map { g -> g.tasks.filter { !it.locked }.map { it.id } }
    Box(modifier.taskListKeys(keyGroups.flatten(), state, actions, keyGroups)) {
    Column(
        Modifier
            .verticalScroll(rememberScrollState())
            .padding(top = if (phone) 20.dp else 42.dp, start = if (phone) 16.dp else 40.dp, end = if (phone) 16.dp else 40.dp, bottom = if (phone) 96.dp else 120.dp),
    ) {
        TasksHead(state, actions, phone)
        if (list != TaskList.All) {
            if (phone) TaskFilterBar(state, actions, Modifier.padding(top = 16.dp)) else TaskFilterLine(state, actions, Modifier.padding(top = 12.dp))
        }
        if (phone) {
            if (list == TaskList.Upcoming) {
                Row(
                    Modifier.padding(top = 12.dp).background(p.bgHover, RoundedCornerShape(8.dp)).padding(2.dp),
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    for (label in listOf("Mine", "Everyone")) {
                        val active = (label == "Everyone") == state.everyone
                        Box(
                            Modifier.height(26.dp)
                                .then(if (active) Modifier.shadow(1.dp, RoundedCornerShape(6.dp), clip = false, ambientColor = p.shadow, spotColor = p.shadow) else Modifier)
                                .background(if (active) p.bgElevated else Color.Transparent, RoundedCornerShape(6.dp))
                                .tappable { actions.setEveryone(label == "Everyone") }
                                .padding(horizontal = 12.dp),
                            contentAlignment = Alignment.Center,
                        ) { WText(label, 13.5f, p.text, weight = 500, lineHeight = 1f) }
                    }
                }
            }
        }
        if (list == TaskList.Today) {
            val stats = remember(state.tasks, state.details, state.user, today) {
                Productivity.of(state, today, state.zone())
            }
            StatsCard(stats, buckets.list(TaskList.Today).size, Modifier.padding(top = if (phone) 12.dp else 20.dp))
        }
        TaskSearchHead(state, actions, phone, ctx, contents, order)
        val top = if (list == TaskList.All) 14.dp else 20.dp
        if (view.status != TaskStatusFilter.Done) {
            if (list == TaskList.Team) {
                TeamTasks(state, actions, phone, contents, order)
            } else if (contents.blocks.isEmpty()) {
                if (list == TaskList.Today && !narrowed) {
                    Column(Modifier.padding(top = 20.dp)) {
                        GroupHeading("Today · " + Due.fmt(today, "EEE d MMM"), null, false)
                        if (canAddTasks(state)) AddTaskRow(Modifier.padding(top = 2.dp)) { actions.newTask(today.toString()) }
                    }
                }
                EmptyState(if (narrowed) TaskList.All else list, phone, Modifier.padding(top = if (list == TaskList.Today && !narrowed) 36.dp else 20.dp))
            } else {
                TaskBlocks(groups, state, actions, phone, Modifier.padding(top = top), order)
            }
        }
        contents.completed?.let { done ->
            CompletedSection(
                done, state, actions, phone, doneOpen, { doneOpen = !doneOpen }, doneLimit, { doneLimit += ViewContents.COMPLETED_PAGE },
                Modifier.padding(top = if (view.status == TaskStatusFilter.Done) top else 22.dp),
            )
        }
    }
    BulkLayer(state, actions, phone, Modifier.align(Alignment.BottomCenter), visible)
    }
}

/**
 * The Tasks header: the title (the view's name), the List | Calendar toggle and ⋯; the subtitle; the workspace chips; and, for a saved
 * view whose workspaces were all deleted, "Pick workspaces".
 */
@Composable
internal fun TasksHead(state: AppState, actions: ShellActions, phone: Boolean) {
    val p = pal()
    val list = state.taskList
    Row(verticalAlignment = Alignment.CenterVertically) {
        WText(state.currentView()?.name ?: list.title, if (phone) 24f else 26f, p.text, Modifier.weight(1f).height(if (phone) 38.dp else 34.dp), weight = 700, lineHeight = if (phone) 38f / 24f else 34f / 26f, tracking = -0.02f)
        PresentationToggle(state.tasksCalendar) { actions.showTasksAs(it) }
        TasksMoreMenu(state, actions, phone)
    }
    WText(list.subtitleFor(state.workspaces.size), 14f, p.textMuted, Modifier.padding(top = 4.dp).height(21.dp), lineHeight = 1.5f, maxLines = 2)
    WorkspaceChips(state, state.taskWorkspaces, Modifier.padding(top = 16.dp)) { actions.setTaskWorkspaces(it) }
    state.currentView()?.takeIf { it.scopeGone }?.let { v -> ScopeGoneBanner(state, actions, v, Modifier.padding(top = 12.dp)) }
}

/** List | Calendar (`PresentationToggle.tsx`: ListChecks and CalendarDays icons) in the Tasks top bar. */
@Composable
internal fun PresentationToggle(calendar: Boolean, onPick: (Boolean) -> Unit) {
    val p = pal()
    val list = androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.tasks_presentation_list)
    val cal = androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.tasks_presentation_calendar)
    Row(
        Modifier.padding(end = 4.dp).background(p.bgHover, RoundedCornerShape(8.dp)).padding(2.dp).testTag("tasks-presentation"),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        for ((on, icon, label) in listOf(Triple(false, Ic.listChecks, list), Triple(true, Ic.calendarDays, cal))) {
            val active = on == calendar
            Box(
                Modifier.size(36.dp, 30.dp)
                    .then(if (active) Modifier.shadow(1.dp, RoundedCornerShape(6.dp), clip = false, ambientColor = p.shadow, spotColor = p.shadow) else Modifier)
                    .background(if (active) p.bgElevated else Color.Transparent, RoundedCornerShape(6.dp))
                    .tappable { onPick(on) }
                    .semantics { contentDescription = label }
                    .testTag(if (on) "show-calendar" else "show-list"),
                contentAlignment = Alignment.Center,
            ) { LIcon(icon, 16.dp, if (active) p.text else p.textMuted) }
        }
    }
}

/** A saved view whose workspaces were all deleted: kept, and it asks for new ones (the view's owner). */
@Composable
private fun ScopeGoneBanner(state: AppState, actions: ShellActions, v: com.notivelo.core.SavedViewInfo, modifier: Modifier) {
    val p = pal()
    var picking by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    Row(
        modifier.fillMaxWidth().background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        LIcon(Ic.info, 15.dp, p.text2)
        WText(androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.android_tasks_scopeGone), 13.5f, p.text2, Modifier.weight(1f), lineHeight = 1.4f, maxLines = 3)
        if (v.canEdit) {
            Box(Modifier.height(30.dp).background(p.accent, RoundedCornerShape(7.dp)).tappable { picking = true }.padding(horizontal = 10.dp).testTag("pick-workspaces"), contentAlignment = Alignment.Center) {
                WText(androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.android_tasks_pickWorkspaces), 13f, Color.White, weight = 600, lineHeight = 1f)
            }
        }
    }
    if (picking) PickWorkspacesDialog(state, onSave = { ids -> picking = false; actions.pickViewWorkspaces(v.id, ids) }) { picking = false }
}

/** Ticks for each workspace (none ticked: all of them). */
@Composable
internal fun PickWorkspacesDialog(state: AppState, onSave: (Set<String>) -> Unit, onDismiss: () -> Unit) {
    val p = pal()
    var picked by remember { mutableStateOf(state.taskWorkspaces) }
    PickerDialog(androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.android_tasks_pickWorkspaces), onDismiss) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            for (w in state.workspaces) {
                val on = w.id in picked
                Row(Modifier.fillMaxWidth().tappable { picked = if (on) picked - w.id else picked + w.id }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    val box = RoundedCornerShape(4.dp)
                    Box(Modifier.size(18.dp).background(if (on) p.accentSolid else Color.Transparent, box).border(1.dp, if (on) p.accentSolid else p.borderStrong, box), contentAlignment = Alignment.Center) {
                        if (on) LIcon(Ic.check, 13.dp, p.textOnAccent)
                    }
                    WText(w.name, 14f, p.text, lineHeight = 1.3f)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Spacer(Modifier.weight(1f))
                PickerButton("Cancel", false, onClick = onDismiss)
                PickerButton("Save", true) { onSave(picked) }
            }
        }
    }
}

@Composable
internal fun GroupHeading(title: String, count: Int?, overdue: Boolean) {
    val p = pal()
    Row(
        Modifier.fillMaxWidth().drawBehind {
            drawRect(p.border, Offset(0f, size.height - 1.dp.toPx()), Size(size.width, 1.dp.toPx()))
        }.padding(top = 8.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        WText(title, 13.5f, if (overdue) p.danger else p.text, weight = 650, lineHeight = 1.3f)
        if (count != null) WText("$count", 12f, p.textMuted, weight = 500, lineHeight = 1.3f)
    }
}

/** Viewers can't add tasks: no "Add task" under a group for them (TaskRow.tsx `InlineAdd`). */
internal fun canAddTasks(state: AppState): Boolean = state.preview || state.workspaceNamed(state.newTaskWorkspaceId)?.role != "viewer"

@Composable
internal fun AddTaskRow(modifier: Modifier, onClick: () -> Unit) {
    val p = pal()
    Row(
        modifier.tappable(onClick).padding(vertical = 8.dp, horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        LIcon(Ic.plus, 15.dp, p.textMuted)
        WText("Add task", 13.5f, p.textMuted, lineHeight = 1.4f)
    }
}

@Composable
internal fun EmptyState(list: TaskList, phone: Boolean, modifier: Modifier) {
    val p = pal()
    if (list == TaskList.Today) {
        Column(modifier.fillMaxWidth().padding(vertical = 40.dp, horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text("☀️", fontSize = 40.sp, maxLines = 1, softWrap = false)
            WText("You’re all caught up", 15f, p.text, Modifier.padding(top = 6.dp), weight = 700, lineHeight = 1.4f)
            WText(
                "Nothing due today. Enjoy it — or plan ahead in Upcoming.", if (phone) 15f else 14f, p.textMuted,
                Modifier.padding(top = 8.dp), lineHeight = if (phone) 1.5f else 1.4f, maxLines = 3, align = TextAlign.Center,
            )
        }
    } else {
        val msg = when (list) {
            TaskList.My -> "No tasks assigned to you."
            TaskList.Upcoming -> "Nothing scheduled."
            else -> "No tasks match these filters."
        }
        Box(modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) { WText(msg, 14f, p.textMuted, lineHeight = 1.4f) }
    }
}

/** Today's stats card: done today, left, day streak, a week of bars, the progress line. */
@Composable
private fun StatsCard(stats: Productivity, left: Int, modifier: Modifier) {
    val p = pal()
    val done = stats.doneToday
    val most = maxOf(1, stats.week.maxOrNull() ?: 0)
    val shape = RoundedCornerShape(12.dp)
    val total = maxOf(done + left, 1)
    val today = LocalToday.current
    val dow = today.dayOfWeek.value % 7 // Sunday 0
    val letters = listOf("S", "M", "T", "W", "T", "F", "S")
    Box(modifier.fillMaxWidth().background(p.bgElevated, shape).border(1.dp, p.border, shape).clip(shape)) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(24.dp)) {
            Stat("$done", "done today")
            Stat("$left", "left")
            Stat("${stats.streak}", "day streak")
            Spacer(Modifier.weight(1f))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Bottom) {
                for (i in 0..6) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Box(Modifier.size(10.dp, 32.dp).background(p.bgHover, RoundedCornerShape(3.dp)), contentAlignment = Alignment.BottomCenter) {
                            val n = stats.week.getOrElse(i) { 0 }
                            if (n > 0) Box(Modifier.size(10.dp, 32.dp * (n.toFloat() / most)).background(if (i == 6) p.accent else p.textMuted, RoundedCornerShape(3.dp)))
                        }
                        WText(letters[((dow - (6 - i)) % 7 + 7) % 7], 10.5f, p.textMuted, lineHeight = 1.3f)
                    }
                }
            }
        }
        Box(Modifier.align(Alignment.BottomStart).fillMaxWidth(done.toFloat() / total).height(3.dp).background(p.success))
    }
}

@Composable
private fun Stat(n: String, label: String) {
    val p = pal()
    Column {
        WText(n, 22f, p.text, weight = 700, lineHeight = 1.45f)
        WText(label, 12f, p.textMuted, lineHeight = 1.3f)
    }
}

/**
 * The Tasks view's ⋯ (right of the title; the web's phone menu): "Select tasks" (in the mode: "Done selecting"), on phones Group by and
 * Sort (tablets have them in the ribbon), Completed, Reset view, Print tasks.
 */
@Composable
private fun TasksMoreMenu(state: AppState, actions: ShellActions, phone: Boolean) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    val print = rememberTaskPrinter(state, actions)
    val order = rememberTaskOrder(state, actions)
    val v = state.taskView
    Box {
        Box(Modifier.size(44.dp).testTag("tasks-more").tappable { open = true }, contentAlignment = Alignment.Center) { LIcon(Ic.ellipsis, 18.dp, p.text2) }
        Menu(open, { open = false }) {
            if (state.taskSelectMode) {
                MenuRow("Done selecting", false, icon = Ic.squareCheckBig) {
                    open = false
                    actions.endTaskSelect()
                }
            } else {
                MenuRow("Select tasks", false, icon = Ic.squareCheckBig) {
                    open = false
                    actions.startTaskSelect()
                }
            }
            val line: @Composable () -> Unit = { Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border)) }
            val label: @Composable (String) -> Unit = { WText(it, 12f, p.textMuted, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), weight = 600, lineHeight = 1.3f) }
            line()
            if (phone) {
                label("Group by")
                for (g in TaskGrouping.entries) MenuRow(g.label, g == v.group, icon = if (g == v.group) Ic.check else null) { actions.setTaskView(v.copy(group = g)) }
                line()
                label("Sort")
                for (s in TaskSort.entries) MenuRow(s.label, s == order.sort, icon = if (s == order.sort) Ic.check else null) { order.pickSort(s) }
                line()
            }
            MenuRow("Completed", v.showCompleted, icon = if (v.showCompleted) Ic.check else null) { actions.setTaskView(v.copy(showCompleted = !v.showCompleted)) }
            order.reset?.let { reset ->
                MenuRow("Reset view", false, icon = Ic.rotateCcw) {
                    open = false
                    reset()
                }
            }
            MenuRow("Print tasks", false, icon = Ic.printer) {
                open = false
                print()
            }
        }
    }
}
