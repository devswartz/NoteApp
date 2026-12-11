package com.notivelo.app.ui.calendar

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.CalendarGrid
import com.notivelo.app.data.CalendarMode
import com.notivelo.app.data.CalendarState
import com.notivelo.app.data.CalendarStatus
import com.notivelo.app.data.CalendarTasks
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.page.priorityColor
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.ui.tappable
import com.notivelo.core.Task
import java.time.LocalDate

/** The calendar lists for the state, as of the screen's "today". */
@Composable
fun rememberCalendarTasks(state: AppState): CalendarTasks {
    val me = state.user?.id
    return remember(state.tasks, state.details, state.teams, state.calendar, me, state.taskWorkspaces) {
        val chips = state.taskWorkspaces
        CalendarGrid.visible(if (chips.isEmpty()) state.tasks else state.tasks.filter { it.workspaceId in chips }, state.calendar, me, state.details, state.teams)
    }
}

/**
 * The Calendar view (`CalendarView.tsx`, LOOK.md 4.10): month (six weeks, Monday first) or week, the "No date" tray (beside
 * the grid on tablets, under it on phones), Status. Touch rules as the web's: in Month a tap on a day opens that week; in
 * Week a tap on a day (or its +) adds a task on it, a tap on a task opens it. Tablets step and switch from the Calendar
 * ribbon; phones have Today, the arrows and Month / Week in the header.
 */
@Composable
fun CalendarScreen(state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier) {
    val p = pal()
    val today = LocalToday.current
    val cal = state.calendar
    val cursor = CalendarGrid.parse(cal.cursor, today)
    val shown = rememberCalendarTasks(state)
    val days = CalendarGrid.days(cursor, cal.mode)
    val show = { d: LocalDate, mode: CalendarMode -> actions.setCalendar(cal.copy(cursor = CalendarGrid.cursorFor(d, today), mode = mode)) }
    val drag = rememberCalendarDrag()
    // Day targets of another month or week must not catch a drop (the cells are keyed by day, so the new ones register).
    remember(days.first(), cal.mode) { drag.targets.keys.removeAll { it != NO_DATE }; true }
    CalendarDragHost(drag, state, actions, modifier) {
        Column(
            Modifier
                .verticalScroll(rememberScrollState(), enabled = drag.taskId == null)
                .padding(top = if (phone) 12.dp else 24.dp, start = if (phone) 8.dp else 40.dp, end = if (phone) 8.dp else 40.dp, bottom = if (phone) 96.dp else 40.dp),
        ) {
            Header(cal, cursor, today, phone, actions, show)
            Spacer(Modifier.height(14.dp))
            if (phone) {
                Grid(days, cursor, today, cal.mode, shown, phone = true, actions, show, drag)
                Spacer(Modifier.height(16.dp))
                Tray(shown.undated, phone = true, actions, drag, Modifier.fillMaxWidth())
            } else {
                Row(verticalAlignment = Alignment.Top) {
                    Column(Modifier.weight(1f)) { Grid(days, cursor, today, cal.mode, shown, phone = false, actions, show, drag) }
                    Spacer(Modifier.width(16.dp))
                    Tray(shown.undated, phone = false, actions, drag, Modifier.width(220.dp))
                }
            }
            WText(
                if (cal.mode == CalendarMode.Month) "Tap a day to see its tasks." else "Tap a day to add a task. Tap a task to change its date.",
                12.5f, p.textMuted, Modifier.padding(top = 12.dp, start = 4.dp), lineHeight = 1.4f, maxLines = 2,
            )
        }
    }
}

@Composable
private fun Header(
    cal: CalendarState,
    cursor: LocalDate,
    today: LocalDate,
    phone: Boolean,
    actions: ShellActions,
    show: (LocalDate, CalendarMode) -> Unit,
) {
    val p = pal()
    val title = CalendarGrid.title(cursor, cal.mode)
    if (phone) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                WText(title, 24f, p.text, Modifier.widthIn(min = 200.dp), weight = 700, lineHeight = 1.3f, tracking = -0.02f)
                Spacer(Modifier.width(12.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    TodayButton { show(today, cal.mode) }
                    ChevronButton(Ic.chevronLeft, stringResource(R.string.common_previous)) { show(CalendarGrid.step(cursor, cal.mode, -1), cal.mode) }
                    ChevronButton(Ic.chevronRight, stringResource(R.string.common_next)) { show(CalendarGrid.step(cursor, cal.mode, 1), cal.mode) }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Spacer(Modifier.weight(1f))
                FeedButton(actions)
                Spacer(Modifier.width(10.dp))
                StatusPicker(cal, phone = true, actions)
                Spacer(Modifier.width(10.dp))
                Segmented(listOf("Month", "Week"), if (cal.mode == CalendarMode.Month) 0 else 1) { i ->
                    actions.setCalendar(cal.copy(mode = if (i == 0) CalendarMode.Month else CalendarMode.Week))
                }
            }
        }
    } else {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            WText(title, 24f, p.text, Modifier.widthIn(min = 200.dp), weight = 700, lineHeight = 1.3f, tracking = -0.02f)
            Spacer(Modifier.weight(1f))
            FeedButton(actions)
            Spacer(Modifier.width(12.dp))
            StatusPicker(cal, phone = false, actions)
        }
    }
}

/** "Calendar feed": opens Settings > Notifications, where the private subscribe-by-URL link is made, copied and reset. */
@Composable
private fun FeedButton(actions: ShellActions) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Box(
        Modifier.height(28.dp)
            .shadow(1.dp, shape, clip = false, ambientColor = p.shadow, spotColor = p.shadow)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .tappable { actions.openCalendarFeed() }
            .padding(horizontal = 10.dp)
            .testTag("calendar-feed"),
        contentAlignment = Alignment.Center,
    ) { WText("Calendar feed", 13.5f, p.text, weight = 500, lineHeight = 1f) }
}

/** "Today" (`.btn.btn-secondary.btn-sm`). */
@Composable
private fun TodayButton(onClick: () -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Box(
        Modifier.height(28.dp)
            .shadow(1.dp, shape, clip = false, ambientColor = p.shadow, spotColor = p.shadow)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .tappable(onClick)
            .padding(horizontal = 10.dp),
        contentAlignment = Alignment.Center,
    ) { WText("Today", 13.5f, p.text, weight = 500, lineHeight = 1f) }
}

@Composable
private fun ChevronButton(icon: Int, label: String, onClick: () -> Unit) {
    Box(Modifier.size(32.dp).tappable(onClick).semantics { contentDescription = label }, contentAlignment = Alignment.Center) { LIcon(icon, 18.dp, pal().text2) }
}

/** The web's `Segmented`: a grey track with the chosen item raised. */
@Composable
internal fun Segmented(labels: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    val p = pal()
    Row(Modifier.background(p.bgHover, RoundedCornerShape(8.dp)).padding(2.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        labels.forEachIndexed { i, label ->
            val active = i == selected
            Box(
                Modifier.height(26.dp)
                    .then(if (active) Modifier.shadow(1.dp, RoundedCornerShape(6.dp), clip = false, ambientColor = p.shadow, spotColor = p.shadow) else Modifier)
                    .background(if (active) p.bgElevated else Color.Transparent, RoundedCornerShape(6.dp))
                    .tappable { onSelect(i) }
                    .padding(horizontal = 12.dp),
                contentAlignment = Alignment.Center,
            ) { WText(label, 13.5f, if (active) p.text else p.text2, weight = 500, lineHeight = 1f) }
        }
    }
}

/** "Status [Open ▾]" (`.select-label` with an `input-sm` select): Open, Completed, All. */
@Composable
private fun StatusPicker(cal: CalendarState, phone: Boolean, actions: ShellActions) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        WText("Status", 13f, p.text2, lineHeight = 1.3f)
        Box {
            val shape = RoundedCornerShape(if (phone) 8.dp else 6.dp)
            Row(
                Modifier.width(if (phone) 112.dp else 98.dp).height(if (phone) 34.dp else 26.dp)
                    .background(p.bg, shape).border(1.dp, p.border, shape)
                    .tappable { open = true }
                    .padding(start = if (phone) 12.dp else 8.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                WText(cal.status.label, if (phone) 16f else 13f, p.text, Modifier.weight(1f), lineHeight = 1.2f)
                LIcon(Ic.chevronDown, if (phone) 16.dp else 14.dp, p.text)
            }
            Menu(open, { open = false }) {
                for (s in CalendarStatus.entries) MenuRow(s.label, s == cal.status) {
                    open = false
                    actions.setCalendar(cal.copy(status = s))
                }
            }
        }
    }
}

// Grid ---------------------------------------------------------------------------------------------------------

@Composable
private fun Grid(
    days: List<LocalDate>,
    cursor: LocalDate,
    today: LocalDate,
    mode: CalendarMode,
    shown: CalendarTasks,
    phone: Boolean,
    actions: ShellActions,
    show: (LocalDate, CalendarMode) -> Unit,
    drag: CalendarDrag,
) {
    val p = pal()
    if (phone && mode == CalendarMode.Week) {
        // Phones: the week is an agenda, one row per day.
        Column(Modifier.fillMaxWidth().gridOuter(p)) {
            for (d in days) key(d.toString(), mode) { WeekAgendaDay(d, today, shown.byDay[d.toString()].orEmpty(), actions, drag) }
        }
        return
    }
    Row(Modifier.fillMaxWidth()) {
        CalendarGrid.weekdays.forEachIndexed { i, w ->
            Row(Modifier.weight(1f).padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                WText(w, 12f, p.textMuted, weight = 600, lineHeight = 1.3f)
                if (mode == CalendarMode.Week) {
                    val d = days[i]
                    val isToday = d == today
                    Box(
                        Modifier.padding(start = 6.dp)
                            .then(if (isToday) Modifier.background(p.accentSolid, RoundedCornerShape(10.dp)).padding(horizontal = 7.dp) else Modifier),
                    ) { WText("${d.dayOfMonth}", 12f, if (isToday) p.textOnAccent else p.text, weight = 600, lineHeight = 1.3f) }
                }
            }
        }
    }
    Column(Modifier.fillMaxWidth().gridOuter(p)) {
        for (week in days.chunked(7)) {
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
                for (d in week) key(d.toString(), mode) {
                    val out = mode == CalendarMode.Month && d.month != cursor.month
                    DayCell(
                        d, today, out, mode, shown.byDay[d.toString()].orEmpty(), phone,
                        Modifier.weight(1f).fillMaxHeight().heightIn(min = if (mode == CalendarMode.Week) 360.dp else if (phone) 72.dp else 110.dp),
                        actions, show, drag,
                    )
                }
            }
        }
    }
}

/** The grid's top and left border (each cell draws its right and bottom one). */
private fun Modifier.gridOuter(p: Palette): Modifier = drawBehind {
    val w = 1.dp.toPx()
    drawRect(p.border, Offset.Zero, Size(size.width, w))
    drawRect(p.border, Offset.Zero, Size(w, size.height))
}

private fun Modifier.cellRules(p: Palette): Modifier = drawBehind {
    val w = 1.dp.toPx()
    drawRect(p.border, Offset(size.width - w, 0f), Size(w, size.height))
    drawRect(p.border, Offset(0f, size.height - w), Size(size.width, w))
}

@Composable
private fun DayCell(
    d: LocalDate,
    today: LocalDate,
    out: Boolean,
    mode: CalendarMode,
    items: List<Task>,
    phone: Boolean,
    modifier: Modifier,
    actions: ShellActions,
    show: (LocalDate, CalendarMode) -> Unit,
    drag: CalendarDrag,
) {
    val p = pal()
    val key = d.toString()
    val dropping = drag.over == key
    Column(
        modifier
            .background(if (dropping) p.accentSoft else if (out) p.bgSubtle else Color.Transparent)
            .cellRules(p)
            .dropTarget(drag, key)
            .tappable { if (mode == CalendarMode.Month) show(d, CalendarMode.Week) else actions.newTask(key) }
            .padding(4.dp),
    ) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            if (mode == CalendarMode.Month) {
                val isToday = d == today
                Box(if (isToday) Modifier.background(p.accentSolid, RoundedCornerShape(10.dp)).padding(horizontal = 7.dp) else Modifier) {
                    WText("${d.dayOfMonth}", 12.5f, if (isToday) p.textOnAccent else if (out) p.textMuted else p.text, weight = 600, lineHeight = 1.4f)
                }
                Spacer(Modifier.weight(1f))
            } else {
                Spacer(Modifier.weight(1f))
                AddButton { actions.newTask(key) }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            val limit = if (mode == CalendarMode.Month) CalendarGrid.MONTH_LIMIT else Int.MAX_VALUE
            for (t in items.take(limit)) {
                // Month chips are too small to tap on a touch screen: the tap goes to the day (the web's pointer-events: none).
                TaskChip(t, today, full = mode == CalendarMode.Week, phone, if (mode == CalendarMode.Week) ({ actions.openTask(t.id) }) else null, drag)
            }
            if (items.size > limit) {
                WText("+${items.size - limit} more", 12f, p.textMuted, Modifier.padding(horizontal = 6.dp).tappable { show(d, CalendarMode.Week) }, lineHeight = 1.4f)
            }
        }
    }
}

/** A phone week row: "Saturday 21 Nov" (accent today), a + button, the day's tasks full width. */
@Composable
private fun WeekAgendaDay(d: LocalDate, today: LocalDate, items: List<Task>, actions: ShellActions, drag: CalendarDrag) {
    val p = pal()
    val key = d.toString()
    Column(
        Modifier.fillMaxWidth().heightIn(min = 64.dp)
            .background(if (drag.over == key) p.accentSoft else Color.Transparent)
            .cellRules(p)
            .dropTarget(drag, key)
            .tappable { actions.newTask(key) }
            .padding(4.dp),
    ) {
        Row(Modifier.fillMaxWidth().padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            WText(CalendarGrid.dayLabel(d), 12.5f, if (d == today) p.accent else p.text, Modifier.weight(1f), weight = 600, lineHeight = 1.4f)
            Box(Modifier.size(44.dp).tappable { actions.newTask(key) }, contentAlignment = Alignment.Center) { LIcon(Ic.plus, 13.dp, p.text2) }
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            for (t in items) TaskChip(t, today, full = true, phone = true, onClick = { actions.openTask(t.id) }, drag = drag, minHeight = 44.dp)
        }
    }
}

@Composable
private fun AddButton(onClick: () -> Unit) {
    Box(Modifier.size(24.dp).tappable(onClick), contentAlignment = Alignment.Center) { LIcon(Ic.plus, 13.dp, pal().text2) }
}

/**
 * A task chip (`.cal-task`): 12 (phones 10.5) on `--bg-hover`, radius 5, a 3 (phones 2) left border in the priority colour;
 * overdue in red, done struck through and muted; the time first in 600. [full]: wraps (week and tray), else one line.
 * Long-press starts a drag to another day or the tray.
 */
@Composable
internal fun TaskChip(
    t: Task,
    today: LocalDate,
    full: Boolean,
    phone: Boolean,
    onClick: (() -> Unit)?,
    drag: CalendarDrag,
    minHeight: Dp = 0.dp,
) {
    val p = pal()
    val small = phone && !full
    val overdue = !t.done && t.dueDate != null && t.dueDate!! < today.toString()
    val bar = priorityColor(p, t.priority.toInt())
    val color = if (t.done) p.textMuted else if (overdue) p.danger else p.text
    val fontSize = if (small) 10.5f else 12f
    val time = if (small) null else CalendarGrid.time(t.dueTime)
    val text = buildAnnotatedString {
        if (time != null) withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = p.text2)) { append("$time ") }
        append(if (t.locked) "Locked task" else t.title.ifEmpty { "Untitled" })
    }
    val barW = if (small) 2.dp else 3.dp
    Box(
        Modifier.fillMaxWidth().heightIn(min = minHeight)
            .clip(RoundedCornerShape(5.dp))
            .background(if (drag.taskId == t.id) p.bgActive else p.bgHover)
            .drawBehind { drawRect(bar, Offset.Zero, Size(barW.toPx(), size.height)) }
            .dragSource(drag, t)
            .then(if (onClick != null) Modifier.tappable(onClick) else Modifier)
            .padding(start = barW + (if (small) 3.dp else 6.dp), end = if (small) 3.dp else 6.dp, top = if (full) 4.dp else if (small) 1.dp else 2.dp, bottom = if (full) 4.dp else if (small) 1.dp else 2.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(
            text = text,
            color = color,
            style = WebType.style(fontSize, 400, 1.4f).copy(textDecoration = if (t.done) TextDecoration.LineThrough else null),
            maxLines = if (full) Int.MAX_VALUE else 1,
            softWrap = full,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

// Tray ---------------------------------------------------------------------------------------------------------

/** "No date" (`.cal-tray`): the open undated tasks; dropping a task here clears its date. */
@Composable
private fun Tray(undated: List<Task>, phone: Boolean, actions: ShellActions, drag: CalendarDrag, modifier: Modifier) {
    val p = pal()
    val today = LocalToday.current
    val shape = RoundedCornerShape(12.dp)
    val dropping = drag.over == NO_DATE
    Column(
        modifier
            .background(if (dropping) p.accentSoft else Color.Transparent, shape)
            .border(1.dp, if (dropping) p.accent else p.border, shape)
            .dropTarget(drag, NO_DATE)
            .padding(8.dp),
    ) {
        Row(
            Modifier.fillMaxWidth().drawBehind {
                drawRect(p.border, Offset(0f, size.height - 1.dp.toPx()), Size(size.width, 1.dp.toPx()))
            }.padding(top = 8.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            WText("No date", 13.5f, p.text, weight = 650, lineHeight = 1.3f)
            if (undated.isNotEmpty()) WText("${undated.size}", 12f, p.textMuted, weight = 500, lineHeight = 1.3f)
        }
        Spacer(Modifier.height(6.dp))
        if (undated.isEmpty()) {
            WText("Drop a task here to clear its date.", 12.5f, p.textMuted, lineHeight = 1.4f, maxLines = 2)
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                for (t in undated) TaskChip(t, today, full = true, phone, { actions.openTask(t.id) }, drag, minHeight = if (phone) 24.dp else 0.dp)
            }
        }
    }
}
