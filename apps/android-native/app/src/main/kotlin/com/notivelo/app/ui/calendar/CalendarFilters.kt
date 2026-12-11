package com.notivelo.app.ui.calendar

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.NO_TEAM
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.ui.tappable
import com.notivelo.app.ui.tasks.orderedTeams

/**
 * The Calendar ribbon's Tags and Team menus (`SectionRibbons.tsx`): Tags ticks any number (a task with any of them shows);
 * Team picks one (its subteams included) or "No team". [button] draws the ribbon button.
 */
@Composable
fun CalendarFilterButtons(
    state: AppState,
    actions: ShellActions,
    button: @Composable (icon: Int, active: Boolean, caret: Boolean, onClick: () -> Unit) -> Unit,
) {
    val cal = state.calendar
    var tagsOpen by remember { mutableStateOf(false) }
    var teamOpen by remember { mutableStateOf(false) }
    Box {
        button(Ic.tag, cal.tags.isNotEmpty(), true) { tagsOpen = true }
        Menu(tagsOpen, { tagsOpen = false }) {
            if (state.tags.isEmpty()) MenuRow("No tags yet", false) { tagsOpen = false }
            for (tag in state.tags.sortedBy { it.name.lowercase() }) {
                MenuRow(tag.name, tag.id in cal.tags, icon = if (tag.id in cal.tags) Ic.check else null) {
                    actions.setCalendar(cal.copy(tags = if (tag.id in cal.tags) cal.tags - tag.id else cal.tags + tag.id))
                }
            }
            if (cal.tags.isNotEmpty()) MenuRow("Clear", false) {
                tagsOpen = false
                actions.setCalendar(cal.copy(tags = emptySet()))
            }
        }
    }
    Box {
        button(Ic.usersRound, cal.team != null, true) { teamOpen = true }
        Menu(teamOpen, { teamOpen = false }) {
            val pick = { team: String? ->
                teamOpen = false
                actions.setCalendar(cal.copy(team = team))
            }
            MenuRow("Any team", cal.team == null) { pick(null) }
            MenuRow("No team", cal.team == NO_TEAM) { pick(NO_TEAM) }
            for (t in orderedTeams(state.teams)) MenuRow(TaskEdit.teamLabel(t, state.teams), cal.team == t.id) { pick(t.id) }
            if (state.teams.isEmpty()) {
                WText(stringResource(R.string.calendar_noTeams), 12.5f, pal().textMuted, Modifier.padding(horizontal = 12.dp, vertical = 6.dp), lineHeight = 1.35f, maxLines = 3)
            }
            if (cal.team != null) MenuRow(stringResource(R.string.calendar_removeTeamFilter), false) { pick(null) }
        }
    }
}

/**
 * Phones have no ribbon: the drawer's Calendar panel has a Filters group (the web's assignee select, here "Assigned to me" or
 * "Everyone"), and Tags and Team as the ribbon's menus.
 */
@Composable
fun CalendarPhoneFilters(state: AppState, actions: ShellActions) {
    val p = pal()
    val cal = state.calendar
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        WText("FILTERS", 11.5f, p.textMuted, Modifier.height(26.dp).padding(top = 5.dp), weight = 600, tracking = 0.04f)
        WText("Assignee", 12.5f, p.textMuted, lineHeight = 1.3f)
        Segmented(listOf("Assigned to me", "Everyone"), if (cal.everyone) 1 else 0) { i -> actions.setCalendar(cal.copy(everyone = i == 1)) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CalendarFilterButtons(state, actions) { icon, active, _, onClick ->
                val shape = RoundedCornerShape(8.dp)
                Row(
                    Modifier.height(36.dp)
                        .background(if (active) p.accentSoft else p.bg, shape)
                        .border(1.dp, if (active) p.accent else p.border, shape)
                        .tappable(onClick)
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    LIcon(icon, 15.dp, if (active) p.accent else p.text2)
                    WText(if (icon == Ic.tag) "Tags" else "Team", 13.5f, if (active) p.accent else p.text, weight = 500, lineHeight = 1f)
                    LIcon(Ic.chevronDown, 12.dp, if (active) p.accent else p.text2)
                }
            }
        }
    }
}
