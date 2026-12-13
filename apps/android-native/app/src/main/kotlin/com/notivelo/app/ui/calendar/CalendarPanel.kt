package com.notivelo.app.ui.calendar

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.CalendarGrid
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.tappable
import java.time.LocalDate

/**
 * The Calendar panel (`CalendarPanel.tsx`, LOOK.md 4.3): "Calendar", then a small month to jump to a date (today accent 700,
 * the shown day accent-solid, a dot under days with open tasks). It follows the big calendar to another month.
 */
@Composable
fun CalendarPanel(state: AppState, actions: ShellActions, onPicked: () -> Unit = {}, showTitle: Boolean = true, extra: @Composable () -> Unit = {}) {
    val p = pal()
    val today = LocalToday.current
    val selected = CalendarGrid.parse(state.calendar.cursor, today)
    var shown by remember(selected.year, selected.monthValue) { mutableStateOf(selected.withDayOfMonth(1)) }
    val busy = remember(state.tasks, state.taskWorkspaces) {
        CalendarGrid.busyDays(if (state.taskWorkspaces.isEmpty()) state.tasks else state.tasks.filter { it.workspaceId in state.taskWorkspaces })
    }
    Column(Modifier.fillMaxWidth()) {
        if (showTitle) WText("Calendar", 15f, p.text, Modifier.padding(horizontal = 16.dp).height(52.dp).padding(top = 15.dp), weight = 650, lineHeight = 1.3f)
        Column(Modifier.padding(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 12.dp)) {
            Row(Modifier.fillMaxWidth().padding(start = 4.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                WText(CalendarGrid.title(shown, com.notivelo.app.data.CalendarMode.Month), 13f, p.text, Modifier.weight(1f), weight = 600, lineHeight = 1.3f)
                Box(Modifier.size(24.dp).tappable { shown = shown.minusMonths(1) }, contentAlignment = Alignment.Center) { LIcon(Ic.chevronLeft, 15.dp, p.text2) }
                Box(Modifier.size(24.dp).tappable { shown = shown.plusMonths(1) }, contentAlignment = Alignment.Center) { LIcon(Ic.chevronRight, 15.dp, p.text2) }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                for (w in CalendarGrid.weekdays) {
                    Box(Modifier.weight(1f).padding(vertical = 2.dp), contentAlignment = Alignment.Center) {
                        WText(w.take(1), 10.5f, p.textMuted, weight = 600, lineHeight = 1.3f)
                    }
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                for (week in CalendarGrid.monthGrid(shown).chunked(7)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                        for (d in week) MiniDay(d, shown, today, selected, d.toString() in busy, Modifier.weight(1f)) {
                            actions.setCalendar(state.calendar.copy(cursor = CalendarGrid.cursorFor(d, today)))
                            onPicked()
                        }
                    }
                }
            }
        }
        extra()
    }
}

@Composable
private fun MiniDay(d: LocalDate, month: LocalDate, today: LocalDate, selected: LocalDate, busy: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val p = pal()
    val isSelected = d == selected
    val color = when {
        isSelected -> Color.White
        d == today -> p.accent
        d.month != month.month -> p.textMuted
        else -> p.text2
    }
    Box(
        modifier.aspectRatio(1f)
            .background(if (isSelected) p.accentSolid else Color.Transparent, RoundedCornerShape(7.dp))
            .tappable(onClick),
        contentAlignment = Alignment.Center,
    ) {
        WText("${d.dayOfMonth}", 11.5f, color, weight = if (isSelected) 600 else if (d == today) 700 else 400, lineHeight = 1.2f)
        if (busy) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 3.dp).size(4.dp).background(color.copy(alpha = 0.6f), CircleShape))
    }
}
