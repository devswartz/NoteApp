package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.notivelo.app.R
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.data.TaskList
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.ui.tappable

/** The filter context for the state, as of the screen's "today". */
@Composable
fun taskContext(state: AppState): TaskContext {
    val today = LocalToday.current
    return remember(state.user, today, state.details, state.teams, state.tree, state.members, state.tags, state.taskWorkspaces, state.workspaces) {
        TaskContext(state.user?.id, today, state.details, state.scopeTeams(), state.tree, state.scopeMembers(), state.scopeTags(), state.taskWorkspaces)
    }
}

/**
 * Tasks across workspaces (§4): the pickers and matching read the selected workspaces' people (once each, by user id), teams and
 * tags; the look scenes and older states without per-workspace lists use the combined ones.
 */
fun AppState.scopeTags(): List<com.notivelo.core.TaskTag> =
    if (tagsBy.isEmpty()) tags else com.notivelo.app.data.TasksAcross.inSelected(tagsBy, selectedWorkspaces).distinctBy { it.id }
fun AppState.scopeTeams(): List<com.notivelo.core.TaskTeam> =
    if (teamsBy.isEmpty()) teams else com.notivelo.app.data.TasksAcross.inSelected(teamsBy, selectedWorkspaces).distinctBy { it.id }
fun AppState.scopeMembers(): List<com.notivelo.core.WorkspaceMember> =
    if (membersBy.isEmpty()) members else com.notivelo.app.data.TasksAcross.people(membersBy, selectedWorkspaces)

/** One picker row per name (tags or teams merged by name); its value is the id already stored for that name, else the first. */
private fun mergedOptions(merged: List<com.notivelo.app.data.MergedName>, stored: Set<String>, label: (com.notivelo.app.data.MergedName) -> String): List<Pair<String, String>> =
    merged.map { m -> (m.ids.firstOrNull { it in stored } ?: m.ids.first()) to label(m) }

/** The ribbon icon of a filter kind. */
fun FilterKind.icon(): Int = when (this) {
    FilterKind.Status -> Ic.eye
    FilterKind.Assignee, FilterKind.AssignedBy -> Ic.user
    FilterKind.Tags, FilterKind.NoTags -> Ic.tag
    FilterKind.Team -> Ic.usersRound
    FilterKind.Priority -> Ic.flag
    FilterKind.Due -> Ic.calendarDays
    FilterKind.Source -> Ic.fileText
    FilterKind.Notebook -> Ic.bookOpen
    FilterKind.Section -> Ic.listTree
    FilterKind.Page -> Ic.fileText
}

/** The values a filter menu offers (value, label), as the web's `FilterChips` menus. */
fun filterOptions(kind: FilterKind, state: AppState): List<Pair<String, String>> {
    val me = state.user?.id
    val people = state.scopeMembers().filter { it.id != me }.sortedBy { it.name.lowercase() }
    val tags = state.scopeTags()
    val teams = state.scopeTeams()
    return when (kind) {
        FilterKind.Status -> TaskStatusFilter.entries.map { it.key to it.label }
        FilterKind.Assignee -> listOf("me" to "Me", "others" to "Someone else", "unassigned" to "Unassigned") + people.map { it.id to it.name }
        FilterKind.AssignedBy -> listOf("me" to "Me") + people.map { it.id to it.name }
        FilterKind.Tags, FilterKind.NoTags -> mergedOptions(
            com.notivelo.app.data.TasksAcross.mergedTags(tags.sortedBy { it.name.lowercase() }),
            if (kind == FilterKind.Tags) state.taskView.tags else state.taskView.noTags,
        ) { it.name }
        FilterKind.Team -> {
            val ordered = orderedTeams(teams)
            val labels = ordered.associate { it.id to TaskEdit.teamLabel(it, teams) }
            listOf("none" to "No team") + mergedOptions(com.notivelo.app.data.TasksAcross.mergedTeams(ordered), state.taskView.teams) { m -> labels[m.ids.first()] ?: m.name }
        }
        FilterKind.Priority -> listOf("1" to "Priority 1", "2" to "Priority 2", "3" to "Priority 3", "4" to "No priority")
        FilterKind.Due -> TaskDueFilter.entries.map { it.key to it.label }
        FilterKind.Source -> listOf("notes" to "On pages", "standalone" to "Standalone")
        FilterKind.Notebook -> state.tree?.notebooks?.sortedBy { it.position }?.map { it.id to it.name }.orEmpty()
        FilterKind.Section -> state.tree?.sections?.sortedBy { it.position }?.map { it.id to it.name }.orEmpty()
        // only the note's Task menu sets it; its chip offers the page it has
        FilterKind.Page -> state.taskView.pages.map { id -> id to (state.tree?.pages?.firstOrNull { it.id == id }?.title?.ifEmpty { "Untitled" } ?: "Page") }
    }
}

/** The kinds under More filters. */
val MORE_FILTERS = listOf(FilterKind.Due, FilterKind.Source, FilterKind.AssignedBy, FilterKind.NoTags, FilterKind.Notebook, FilterKind.Section)

/**
 * The rows of one filter's menu: "Is" / "Is not" for the kinds that negate, the values with ticks (Status and Due pick one and
 * close), "Include subteams" for Team, Clear. [onBack] shows "‹ More filters" first.
 */
@Composable
fun FilterMenuRows(kind: FilterKind, state: AppState, actions: ShellActions, close: () -> Unit, onBack: (() -> Unit)? = null) {
    val v = state.taskView
    if (onBack != null) MenuRow("‹ More filters", false) { onBack() }
    if (kind.negatable) {
        MenuRow("Is", kind !in v.negated, icon = if (kind !in v.negated) Ic.check else null) { actions.setTaskView(v.negate(kind, false)) }
        MenuRow("Is not", kind in v.negated, icon = if (kind in v.negated) Ic.check else null) { actions.setTaskView(v.negate(kind, true)) }
        Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(pal().border))
    }
    val single = kind == FilterKind.Status || kind == FilterKind.Due
    val options = filterOptions(kind, state)
    if (options.isEmpty()) MenuRow("Nothing to pick", false) { close() }
    for ((value, label) in options) {
        val on = v.has(kind, value)
        MenuRow(label, on, icon = if (on) Ic.check else null) {
            actions.setTaskView(v.toggled(kind, value))
            if (single) close()
        }
    }
    if (kind == FilterKind.Team) {
        Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(pal().border))
        MenuRow("Include subteams", v.includeSubteams, icon = if (v.includeSubteams) Ic.check else null) { actions.setTaskView(v.copy(includeSubteams = !v.includeSubteams)) }
    }
    if (v.isOn(kind) && kind != FilterKind.Status) {
        MenuRow("Clear", false) {
            actions.setTaskView(v.cleared(kind))
            close()
        }
    }
}

/** A filter kind's menu under its button. */
@Composable
fun FilterMenu(kind: FilterKind, state: AppState, actions: ShellActions, expanded: Boolean, onDismiss: () -> Unit) {
    Menu(expanded, onDismiss) { FilterMenuRows(kind, state, actions, onDismiss) }
}

/** More filters: the kinds, then the chosen kind's values. */
@Composable
fun MoreFiltersMenu(state: AppState, actions: ShellActions, expanded: Boolean, onDismiss: () -> Unit) {
    var kind by remember { mutableStateOf<FilterKind?>(null) }
    val close = {
        kind = null
        onDismiss()
    }
    Menu(expanded, close) {
        val k = kind
        if (k == null) {
            for (m in MORE_FILTERS) MenuRow(m.label, state.taskView.isOn(m), icon = m.icon()) { kind = m }
        } else {
            FilterMenuRows(k, state, actions, close) { kind = null }
        }
    }
}

/**
 * The Tasks ribbon's Organise and Filter groups (`SectionRibbons.tsx`): Group (All tasks, My Tasks), Sort (All tasks), Status
 * (All tasks), Assignee (not My Tasks), Tags, Team, Priority, More filters, Clear filters. [button] draws a ribbon button.
 */
@Composable
fun TaskRibbonFilters(
    state: AppState,
    actions: ShellActions,
    button: @Composable (icon: Int, enabled: Boolean, pressed: Boolean, caret: Boolean, onClick: () -> Unit) -> Unit,
    separator: @Composable () -> Unit,
) {
    val list = state.taskList
    val v = state.taskView
    var open by remember { mutableStateOf<String?>(null) }
    val dismiss = { open = null }
    Box {
        button(Ic.layers, list == TaskList.My || list == TaskList.All, false, true) { open = "group" }
        Menu(open == "group", dismiss) {
            val choices = if (list == TaskList.My) listOf(TaskGrouping.Due, TaskGrouping.Note, TaskGrouping.Priority) else TaskGrouping.entries
            val current = if (list == TaskList.My) v.myGroup else v.group
            for (g in choices) MenuRow(if (list == TaskList.My && g == TaskGrouping.Due) "Date" else g.label, g == current, icon = if (g == current) Ic.check else null) {
                actions.setTaskView(if (list == TaskList.My) v.copy(myGroup = g) else v.copy(group = g))
                dismiss()
            }
        }
    }
    Box {
        // All tasks: every sort; Today, Upcoming and My Tasks: Due date or Manual (ManualOrder.kt).
        val order = rememberTaskOrder(state, actions)
        button(Ic.arrowUpDown, list != TaskList.Team, false, true) { open = "sort" }
        Menu(open == "sort", dismiss) {
            for (s in order.choices) MenuRow(s.label, s == order.sort, icon = if (s == order.sort) Ic.check else null) {
                order.pickSort(s)
                dismiss()
            }
        }
    }
    separator()
    for (kind in listOf(FilterKind.Status, FilterKind.Assignee, FilterKind.Tags, FilterKind.Team, FilterKind.Priority)) {
        val enabled = when (kind) {
            FilterKind.Status -> list == TaskList.All
            FilterKind.Assignee -> list != TaskList.My && list != TaskList.Today
            else -> true
        }
        Box {
            button(kind.icon(), enabled, v.isOn(kind), true) { open = kind.name }
            FilterMenu(kind, state, actions, open == kind.name, dismiss)
        }
    }
    Box {
        button(Ic.slidersHorizontal, true, MORE_FILTERS.any { v.isOn(it) }, true) { open = "more" }
        MoreFiltersMenu(state, actions, open == "more", dismiss)
    }
    button(Ic.funnelX, v.activeKinds.isNotEmpty(), false, false) { actions.setTaskView(v.clearedAll()) }
}

/**
 * Phones (the web's `FilterChips`): "Add filter" lists the kinds, then the kind's values; each filter that is on is a chip
 * ("Assignee is Me") that opens its menu, with an x that clears it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TaskFilterBar(state: AppState, actions: ShellActions, modifier: Modifier = Modifier) {
    val p = pal()
    val ctx = taskContext(state)
    val list = state.taskList
    val v = state.taskView
    val kinds = FilterKind.entries.filter {
        when (it) {
            FilterKind.Status -> list == TaskList.All
            FilterKind.Assignee -> list != TaskList.My && list != TaskList.Today
            else -> true
        }
    }
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Box {
            var adding by remember { mutableStateOf(false) }
            var kind by remember { mutableStateOf<FilterKind?>(null) }
            val close = {
                adding = false
                kind = null
            }
            ChipButton(Ic.plus, "Add filter") { adding = true }
            Menu(adding, close) {
                val k = kind
                if (k == null) {
                    for (m in kinds.filter { it != FilterKind.Page }) MenuRow(m.label, v.isOn(m), icon = m.icon()) { kind = m }
                } else {
                    FilterMenuRows(k, state, actions, close) { kind = null }
                }
            }
        }
        for (kind in v.activeKinds.filter { it in kinds }) key(kind) {
            Box {
                var open by remember { mutableStateOf(false) }
                val (key, joiner, value) = v.chip(kind, ctx)
                val shape = RoundedCornerShape(8.dp)
                Row(
                    Modifier.height(36.dp)
                        .background(p.accentSoft, shape)
                        .border(1.dp, p.accent.copy(alpha = 0.35f), shape)
                        .tappable { open = true }
                        .padding(start = 10.dp, end = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    WText(key, 13.5f, p.text, weight = 500, lineHeight = 1f)
                    if (joiner.isNotEmpty()) WText(joiner, 13.5f, p.textMuted, lineHeight = 1f)
                    WText(value, 13.5f, p.accent, weight = 500, lineHeight = 1f)
                    val removeLabel = stringResource(R.string.taskView_removeFilter)
                    Box(Modifier.size(32.dp).tappable { actions.setTaskView(v.cleared(kind)) }.semantics { contentDescription = removeLabel }, contentAlignment = Alignment.Center) {
                        LIcon(Ic.x, 14.dp, p.text2)
                    }
                }
                FilterMenu(kind, state, actions, open) { open = false }
            }
        }
    }
}

/** "+ Add filter" (`.btn` small with a shadow), also the look of the phone's Sort and Group selects. */
@Composable
internal fun ChipButton(icon: Int?, label: String, trailing: Int? = null, onClick: () -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier
            .height(28.dp)
            .shadow(1.dp, shape, clip = false, ambientColor = p.shadow, spotColor = p.shadow)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .tappable(onClick)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (icon != null) LIcon(icon, 15.dp, p.text)
        WText(label, 13.5f, p.text, weight = 500, lineHeight = 1f)
        if (trailing != null) LIcon(trailing, 13.dp, p.text2)
    }
}

/** Tablets, views other than All tasks: the filters that are on in one muted line, and Clear. */
@Composable
fun TaskFilterLine(state: AppState, actions: ShellActions, modifier: Modifier = Modifier) {
    val p = pal()
    val ctx = taskContext(state)
    val v = state.taskView
    val on = v.activeFilters
    if (on.isEmpty()) return
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        WText(on.joinToString(" · ") { v.summary(it, ctx) }, 13f, p.textMuted, Modifier.weight(1f, fill = false), lineHeight = 1.4f, maxLines = 2)
        Box(Modifier.height(24.dp).tappable { actions.setTaskView(v.clearedAll().copy(status = v.status)) }.padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
            WText("Clear", 13f, p.text2, weight = 500, lineHeight = 1f)
        }
    }
}
