package com.notivelo.app.ui.tasks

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.asUser
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.Avatar
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.tappable
import com.notivelo.core.Task
import java.time.Instant
import java.time.LocalDate

/** A person's numbers on a Team card (`memberStats` in taskViews.ts). */
data class MemberStats(val open: Int, val overdue: Int, val dueToday: Int, val doneThisWeek: Int)

/** One card: a member (or "Unassigned" with a null id). */
class TeamPerson(val id: String?, val name: String, val color: String?)

object TeamStats {
    fun of(all: List<Task>, memberId: String?, today: LocalDate, now: Instant): MemberStats {
        val t = today.toString()
        val weekAgo = now.minusSeconds(7 * 86400L).toString()
        var open = 0
        var overdue = 0
        var dueToday = 0
        var done = 0
        for (x in all) {
            if (x.assigneeId != memberId) continue
            if (!x.done) {
                open++
                if (x.dueDate != null && x.dueDate!! < t) overdue++
                if (x.dueDate == t) dueToday++
            } else if (x.completedAt != null && x.completedAt!! > weekAgo) {
                done++
            }
        }
        return MemberStats(open, overdue, dueToday, done)
    }

    /** The cards: members who can be assigned (viewers only when someone gave them a task), then Unassigned. */
    fun people(state: AppState): List<TeamPerson> =
        state.members.filter { m -> m.role != "viewer" || state.tasks.any { it.assigneeId == m.id } }.map { TeamPerson(it.id, it.name, it.color) } +
            TeamPerson(null, "Unassigned", null)
}

/**
 * Team (`ListViews.tsx` TeamView): "By person" (cards with open, overdue and done-this-week counts and a progress bar; a tap
 * shows only that person) or "By team" (open tasks grouped by team, then No team). The task view's filters apply.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TeamTasks(state: AppState, actions: ShellActions, phone: Boolean, ctx: TaskContext) {
    val p = pal()
    val today = LocalToday.current
    val now = LocalNow.current
    var byTeam by rememberSaveable { mutableStateOf(false) }
    var focus by rememberSaveable { mutableStateOf<String?>(ALL) }
    val view = state.taskView
    val open = remember(state.tasks, view, ctx) { view.filter(state.tasks.filter { !it.done && !it.locked }, ctx) }
    Column(Modifier.fillMaxWidth()) {
        if (state.teams.isNotEmpty()) {
            Box(Modifier.padding(top = 16.dp)) {
                com.notivelo.app.ui.calendar.Segmented(listOf("By person", "By team"), if (byTeam) 1 else 0) { byTeam = it == 1 }
            }
        }
        if (byTeam && state.teams.isNotEmpty()) {
            val blocks = remember(open, ctx) { TaskView.grouped(open, TaskGrouping.Team, TaskSort.Due, ctx) }
            if (blocks.isEmpty()) {
                Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) { WText("No open tasks.", 14f, p.textMuted, lineHeight = 1.4f) }
            } else {
                TaskBlocks(blocks, state, actions, phone, Modifier.padding(top = 20.dp))
            }
            return@Column
        }
        val people = remember(state.members, state.tasks) { TeamStats.people(state) }
        TeamGrid(phone, Modifier.padding(top = 20.dp, bottom = 26.dp)) {
            for (person in people) {
                val s = TeamStats.of(state.tasks, person.id, today, now)
                val key = person.id ?: NONE
                TeamCard(person, s, focus == key) { focus = if (focus == key) ALL else key }
            }
        }
        val shown = if (focus == ALL) people else people.filter { (it.id ?: NONE) == focus }
        Column(verticalArrangement = Arrangement.spacedBy(22.dp)) {
            for (person in shown) {
                val list = TaskView.sorted(open.filter { it.assigneeId == person.id }, TaskSort.Due)
                if (focus == ALL && list.isEmpty()) continue
                Column {
                    GroupHeading(person.name, list.size.takeIf { it > 0 }, false)
                    for (t in list) TaskRow(t, state, actions, phone, today)
                    if (list.isEmpty()) WText("No open tasks.", 12.5f, p.textMuted, Modifier.padding(12.dp), lineHeight = 1.4f)
                }
            }
        }
    }
}

private const val ALL = "*all"
private const val NONE = "*none"

/** `.team-grid`: columns of at least 200 (phones: two), 10 apart. */
@Composable
private fun TeamGrid(phone: Boolean, modifier: Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier.fillMaxWidth()) { measurables, constraints ->
        val gap = 10.dp.roundToPx()
        val width = constraints.maxWidth
        val cols = if (phone) 2 else maxOf(1, (width + gap) / (200.dp.roundToPx() + gap))
        val cell = (width - gap * (cols - 1)) / cols
        val placeables = measurables.map { it.measure(constraints.copy(minWidth = cell, maxWidth = cell, minHeight = 0)) }
        val rows = placeables.chunked(cols)
        val heights = rows.map { r -> r.maxOf { it.height } }
        val total = heights.sum() + gap * maxOf(0, rows.size - 1)
        layout(width, total) {
            var y = 0
            rows.forEachIndexed { i, r ->
                r.forEachIndexed { j, pl -> pl.place(j * (cell + gap), y) }
                y += heights[i] + gap
            }
        }
    }
}

/** `.team-card`: avatar 28 and name, "N open · N overdue · N done this week", a 4 dp progress bar (done of open + done). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TeamCard(person: TeamPerson, s: MemberStats, active: Boolean, onClick: () -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(12.dp)
    Column(
        Modifier
            .then(if (active) Modifier.border(3.dp, p.accentSoft, RoundedCornerShape(15.dp)).padding(3.dp) else Modifier.padding(3.dp))
            .background(p.bgElevated, shape)
            .border(1.dp, if (active) p.accent else p.border, shape)
            .tappable(onClick)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val user = if (person.id != null) com.notivelo.core.WorkspaceMember(person.id, person.name, "", person.color ?: "#6b7280", "member").asUser() else null
            Avatar(user, 28.dp)
            WText(person.name, 14f, p.text, Modifier.weight(1f), weight = 650, lineHeight = 1.3f)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            WText("${s.open} open", 12.5f, p.text2, lineHeight = 1.3f)
            if (s.overdue > 0) WText("${s.overdue} overdue", 12.5f, p.danger, lineHeight = 1.3f)
            WText("${s.doneThisWeek} done this week", 12.5f, p.text2, lineHeight = 1.3f)
        }
        val total = s.open + s.doneThisWeek
        Box(Modifier.fillMaxWidth().height(4.dp).background(p.bgHover, RoundedCornerShape(4.dp))) {
            if (total > 0 && s.doneThisWeek > 0) {
                Box(Modifier.fillMaxWidth(s.doneThisWeek.toFloat() / total).height(4.dp).background(p.success, RoundedCornerShape(4.dp)))
            }
        }
    }
}
