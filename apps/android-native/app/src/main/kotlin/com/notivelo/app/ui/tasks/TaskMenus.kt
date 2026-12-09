package com.notivelo.app.ui.tasks

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Due
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.data.asUser
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.Avatar
import com.notivelo.app.ui.page.priorityColor
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.core.User
import java.time.LocalDate

// The task menus that open in place (the web's TaskControls.tsx DueMenu, PriorityMenu, AssigneeMenu), as rows of the app's dropdown
// (ui/tablet `Menu` / `MenuRow`): used by the task rows' chips and by the select bar's Due, Assign and Priority.

/** Today · Tomorrow · This weekend · Next week (short weekday hints), No date (when one is set), Pick a date… (the month grid). */
@Composable
fun DueMenuRows(current: String?, today: LocalDate, onPick: (LocalDate?) -> Unit, onPickDate: () -> Unit) {
    val icons = mapOf("Today" to Ic.sun, "Tomorrow" to Ic.sunrise, "This weekend" to Ic.calendarDays, "Next week" to Ic.calendarClock)
    for ((label, d) in TaskEdit.dueMenu(today)) {
        MenuRow(label, current == d.toString(), icon = icons[label] ?: Ic.calendarDays, hint = Due.fmt(d, "EEE")) { onPick(d) }
    }
    if (current != null) MenuRow("No date", false, icon = Ic.ban) { onPick(null) }
    MenuRow("Pick a date…", false, icon = Ic.calendarRange) { onPickDate() }
}

/** Priority 1 to 3 (filled flags in their colours) and No priority. */
@Composable
fun PriorityMenuRows(current: Int?, onPick: (Int) -> Unit) {
    val p = pal()
    for (n in 1..4) {
        MenuRow(
            if (n == 4) "No priority" else "Priority $n", current == n,
            icon = if (n < 4) Ic.flagFilled else Ic.flag, iconTint = if (n < 4) priorityColor(p, n) else p.textMuted, hint = "p$n",
        ) { onPick(n) }
    }
}

/** You first, then the people of the task's workspace under their teams (as the assignee picker), Unassigned last. */
@Composable
fun AssigneeMenuRows(state: AppState, current: String?, workspaceId: String?, onPick: (String?) -> Unit) {
    val p = pal()
    val members = state.membersIn(workspaceId)
    val teams = state.teamsIn(workspaceId)
    val me = state.user
    val people: List<User> = remember(members, me) {
        val list = members.filter { it.role != "viewer" || it.id == current }.map { it.asUser() }
        if (me != null && list.none { it.id == me.id }) listOf(me) + list else list
    }
    val byId = people.associateBy { it.id }
    val groups = remember(teams, people) { AssigneeGroups.group(teams, people.map { PersonRef(it.id, it.name) }) }
    if (me != null) MenuRow("${me.name} (you)", current == me.id, leading = { Avatar(byId[me.id] ?: me, 18.dp) }) { onPick(me.id) }
    for (g in groups) {
        if (g.name.isNotEmpty()) WText(g.name, 11.5f, p.textMuted, Modifier.padding(start = (16 + 12 * g.depth).dp, end = 16.dp, top = 8.dp, bottom = 2.dp), weight = 600, lineHeight = 1.3f)
        for (id in g.direct) {
            if (id == me?.id && g.name.isEmpty()) continue
            val u = byId[id] ?: continue
            MenuRow(u.name, current == u.id, leading = { Avatar(u, 18.dp) }) { onPick(u.id) }
        }
    }
    MenuRow("Unassigned", current == null, leading = { LIcon(Ic.userRound, 15.dp, p.textMuted) }) { onPick(null) }
}
