package com.notivelo.app.ui.tablet

import com.notivelo.app.ui.page.TaskMenuRows
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.Tab
import com.notivelo.app.data.TaskList
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.edit.EditorFocus
import com.notivelo.app.edit.NoteEditGroups
import com.notivelo.app.ui.page.PageSettingsButtons
import com.notivelo.app.look.Ic
import com.notivelo.app.media.MediaKind
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.tappable
import com.notivelo.app.ui.pages.canEditNotebook
import com.notivelo.app.ui.pages.canEditPage

/** Ribbon sizes by window width (src/styles/toolbar.css, `RibbonMetrics` in the Apple app): up to 1023 dp the smallest buttons. */
class RibbonMetrics(width: Dp) {
    val small = width <= 1023.dp
    val height: Dp = if (small) 30.dp else 36.dp
    val minWidth: Dp = if (small) 25.dp else 36.dp
    val pad: Dp = if (small) 3.dp else 8.dp
    val icon: Dp = if (small) 16.dp else 18.dp
    val block: Dp = if (small) 84.dp else 124.dp
    val gap: Dp = if (small) 0.dp else 2.dp
    val sepMargin: Dp = if (small) 2.dp else 4.dp
    val padLeft: Dp = if (small) 6.dp else 12.dp
    val padRight: Dp = if (small) 4.dp else 10.dp
}

/**
 * The ribbon for what is on screen (LOOK.md 4.1): the note ribbon on a page, the Tasks ribbon on the task views, the
 * Notes ribbon otherwise. Buttons that need an editor are dimmed and say "not in the native preview yet" (this step
 * only reads pages).
 */
@Composable
fun Ribbon(width: Dp, state: AppState, actions: ShellActions, index: TreeIndex?, onNotYet: (String) -> Unit) {
    val p = pal()
    val m = RibbonMetrics(width)
    val onPage = state.tab == Tab.Notes && state.pageId != null && index?.page(state.pageId) != null
    val shellUi = com.notivelo.app.ui.palette.LocalShellUi.current
    if (shellUi.ribbonCollapsed) {
        val strip = when {
            state.settings != null -> "Navigate"
            state.tab == Tab.Tasks && state.tasksCalendar -> "New · Show · Calendar · Organise · Filter · Views · Print"
            state.tab == Tab.Tasks -> "New · Show · Organise · Filter · Views · Print"
            onPage -> "Text · Lists · Insert · Page · View"
            else -> "New · Import"
        }
        CollapsedRibbon(strip, state, actions) { shellUi.collapseRibbon(false) }
        return
    }
    Row(
        Modifier
            .fillMaxWidth()
            .background(p.bgSidebar)
            .hairline(p.border)
            .padding(start = m.padLeft, end = m.padRight, top = 5.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(m.gap),
    ) {
        com.notivelo.app.ui.HistoryButtons(state, actions)
        when {
            state.settings != null -> RbButton(Ic.arrowLeft, m) { actions.closeSettings() }
            state.tab == Tab.Tasks -> TasksRibbon(m, state, actions, onNotYet)
            onPage -> NoteRibbon(m, state, actions, onNotYet)
            else -> NotesRibbon(m, index, state, onNotYet)
        }
        Spacer(Modifier.weight(1f))
        if (onPage && state.tab == Tab.Notes && state.settings == null) {
            RbButton(Ic.listTree, m, pressed = true) { onNotYet("Hiding the outline") }
            RbButton(Ic.undo2, m, enabled = state.page?.canUndo == true) { actions.undoPage() }
            RbButton(Ic.redo2, m, enabled = state.page?.canRedo == true) { actions.redoPage() }
        }
        Box(Modifier.padding(start = 4.dp).size(28.dp).tappable { shellUi.collapseRibbon(true) }, contentAlignment = Alignment.Center) {
            LIcon(Ic.chevronUp, 16.dp, p.text2)
        }
    }
}

/** The collapsed ribbon (`.ribbon.is-collapsed`): a 30 dp strip naming the groups, with "Show ribbon" at the right; a tap anywhere brings the ribbon back. */
@Composable
private fun CollapsedRibbon(strip: String, state: AppState, actions: ShellActions, onShow: () -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(30.dp)
            .background(p.bgSidebar)
            .hairline(p.border)
            .tappable(onShow)
            .padding(start = 16.dp, end = 10.dp)
            .testTag("ribbon-collapsed"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        com.notivelo.app.ui.HistoryButtons(state, actions, height = 26.dp)
        WText(strip, 12f, p.textMuted, Modifier.weight(1f).padding(start = 8.dp), lineHeight = 1.3f)
        Row(Modifier.height(26.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            WText("Show ribbon", 14f, p.text2, weight = 500, lineHeight = 1.2f)
            LIcon(Ic.chevronDown, 14.dp, p.text2)
        }
    }
}

@Composable
private fun RbSeparator(m: RibbonMetrics) {
    Box(Modifier.padding(horizontal = m.sepMargin).width(1.dp).height(22.dp).background(pal().border))
}

/** One ribbon button (`.bm-btn.rb-btn`): icon, optional caret; pressed = accent on accent-soft; disabled = 0.4. */
@Composable
private fun RbButton(icon: Int, m: RibbonMetrics, enabled: Boolean = true, pressed: Boolean = false, caret: Boolean = false, onClick: () -> Unit) {
    val p = pal()
    val color = if (pressed) p.accent else p.text2
    Row(
        Modifier
            .height(m.height)
            .defaultMinSize(minWidth = m.minWidth)
            .alpha(if (enabled) 1f else 0.4f)
            .background(if (pressed) p.accentSoft else androidx.compose.ui.graphics.Color.Transparent, RoundedCornerShape(6.dp))
            .then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = m.pad),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        LIcon(icon, m.icon, color)
        if (caret) {
            Spacer(Modifier.width(2.dp))
            LIcon(Ic.chevronDown, 12.dp, color, Modifier.alpha(0.7f))
        }
    }
}

@Composable
private fun NotesRibbon(m: RibbonMetrics, index: TreeIndex?, state: AppState, onNotYet: (String) -> Unit) {
    val hasNotebook = index?.notebooks?.isNotEmpty() == true && state.notebookId != null
    val pages = com.notivelo.app.edit.LocalPageActions.current.pages
    val notebook = index?.resolveNotebook(state.notebookId)
    val section = state.sectionId ?: notebook?.let { nb -> index?.sections(nb)?.firstOrNull()?.id }
    // A notebook you only view: New page, From template, New section and Import are off (SectionRibbons.tsx `canEdit`).
    val canEdit = notebook == null || state.canEditNotebook(notebook.id)
    RbButton(Ic.filePlus, m, hasNotebook && section != null && canEdit) { section?.let { pages.newPage(it) } }
    RbButton(Ic.layoutTemplate, m, hasNotebook && section != null && canEdit, caret = true) { section?.let { pages.open(com.notivelo.app.ui.pages.TreeDialog.NewFromTemplate(it)) } }
    RbButton(Ic.folderPlus, m, hasNotebook && canEdit) { notebook?.let { pages.open(com.notivelo.app.ui.pages.TreeDialog.Create(com.notivelo.app.ui.pages.NodeKind.Section, it.id, null)) } }
    RbButton(Ic.bookPlus, m) { pages.open(com.notivelo.app.ui.pages.TreeDialog.Create(com.notivelo.app.ui.pages.NodeKind.Notebook, null, null)) }
    RbSeparator(m)
    RbButton(Ic.upload, m, canEdit, caret = true) { pages.open(com.notivelo.app.ui.pages.TreeDialog.Import(section)) }
}

/** Text, Lists, Insert, Page: the editing controls are dimmed (no box is being edited); Page colour, Rule lines and Print are on. */
@Composable
private fun NoteRibbon(m: RibbonMetrics, state: AppState, actions: ShellActions, onNotYet: (String) -> Unit) {
    // Text, Lists, Insert (edit/RibbonEdit.kt): on while a box is edited, run through EditorFocus; images and files go into that box.
    // A page that can't be shown (no access any more) offers no editing: Text, Lists and Insert are dimmed (Mac audit #72).
    val missing = state.page?.status == com.notivelo.app.data.PageStatus.NoAccess
    val editing = state.page?.editing?.takeIf { !missing }
    val live = state.page?.info != null && !state.preview && !missing
    val pageId = state.pageId
    // The note's Task menu under the Task arrow (ui/page/TaskMenu.kt); not in the look scenes.
    val taskMenu: (@androidx.compose.runtime.Composable androidx.compose.foundation.layout.ColumnScope.(() -> Unit) -> Unit)? =
        if (pageId != null && !state.preview) { close -> TaskMenuRows(state, actions, pageId, hints = true, close = close) } else null
    NoteEditGroups(m, editing != null, EditorFocus.active ?: editing?.engine?.render()?.active, taskMenu) { file -> actions.pickMedia(if (file) MediaKind.File else MediaKind.Image) }
    RbSeparator(m)
    val canEditPage = live && state.canEditPage(pageId)
    if (live) {
        // Draw (the web's ink bar): the pen bar opens under the ribbon. Not in the look scenes, which have no live page.
        RbButton(Ic.pen, m, pressed = state.ink.open && canEditPage, enabled = canEditPage) { actions.toggleDraw() }
        RbSeparator(m)
    }
    if (canEditPage) {
        // Page colour and rule lines (ui/page/PageSettingsMenus.kt): written to the live page.
        val settings = state.page?.info?.settings
        PageSettingsButtons(m, settings?.color ?: "none", settings?.rules ?: "none") { c, r -> actions.setPageSettings(c, r) }
    } else {
        RbButton(Ic.paintBucket, m, enabled = !missing && !live) { onNotYet("Page colour") }
        RbButton(Ic.rows3, m, enabled = !missing && !live) { onNotYet("Rule lines") }
    }
    val pageActions = com.notivelo.app.edit.LocalPageActions.current.pages
    RbButton(Ic.printer, m, enabled = state.pageId != null) { state.pageId?.let { pageActions.printNode(com.notivelo.app.ui.pages.NodeKind.Page, it, true) } }
}

/** The Tasks ribbon (SectionRibbons.tsx): New | Show | Organise | Filter | Views | Print. */
@Composable
private fun TasksRibbon(m: RibbonMetrics, state: AppState, actions: ShellActions, onNotYet: (String) -> Unit) {
    val list = state.taskList
    val fixed = list == TaskList.Today
    RbButton(Ic.plus, m) { actions.newTask() }
    // "Select tasks" (as the ⋯ menu's first item): pressed while the mode is on; a second press ends it.
    RbButton(Ic.squareCheckBig, m, pressed = state.taskSelectMode) { if (state.taskSelectMode) actions.endTaskSelect() else actions.startTaskSelect() }
    RbSeparator(m)
    RbButton(Ic.sun, m, pressed = list == TaskList.Today) { actions.selectTaskList(TaskList.Today) }
    RbButton(Ic.calendarRange, m, pressed = list == TaskList.Upcoming) { actions.selectTaskList(TaskList.Upcoming) }
    RbButton(Ic.inbox, m, pressed = list == TaskList.My) { actions.selectTaskList(TaskList.My) }
    RbButton(Ic.listChecks, m, pressed = list == TaskList.All) { actions.selectTaskList(TaskList.All) }
    RbSeparator(m)
    // Calendar inside Tasks: the List | Calendar toggle, then (shown as a calendar) Today, Previous, Next and Week | Month.
    RbButton(Ic.listChecks, m, pressed = !state.tasksCalendar) { actions.showTasksAs(false) }
    RbButton(Ic.calendarDays, m, pressed = state.tasksCalendar) { actions.showTasksAs(true) }
    if (state.tasksCalendar) {
        RbSeparator(m)
        CalendarGroup(m, state, actions)
    }
    RbSeparator(m)
    com.notivelo.app.ui.tasks.TaskRibbonFilters(
        state, actions,
        button = { icon, enabled, pressed, caret, onClick -> RbButton(icon, m, enabled = enabled, pressed = pressed, caret = caret, onClick = onClick) },
        separator = { RbSeparator(m) },
    )
    RbSeparator(m)
    com.notivelo.app.ui.tasks.SavedViewButtons(state, actions) { icon, enabled, pressed, caret, onClick -> RbButton(icon, m, enabled = enabled, pressed = pressed, caret = caret, onClick = onClick) }
    RbSeparator(m)
    val printTasks = com.notivelo.app.ui.tasks.rememberTaskPrinter(state, actions)
    RbButton(Ic.printer, m) { printTasks() }
}

/** The Tasks ribbon's calendar group (the web's CalendarRibbon, now inside Tasks): Today, Previous, Next | Week, Month. */
@Composable
private fun CalendarGroup(m: RibbonMetrics, state: AppState, actions: ShellActions) {
    val cal = state.calendar
    val today = com.notivelo.app.ui.LocalToday.current
    val cursor = com.notivelo.app.data.CalendarGrid.parse(cal.cursor, today)
    val show = { d: java.time.LocalDate -> actions.setCalendar(cal.copy(cursor = com.notivelo.app.data.CalendarGrid.cursorFor(d, today))) }
    RbButton(Ic.calendarClock, m, enabled = cursor != today) { show(today) }
    RbButton(Ic.chevronLeft, m) { show(com.notivelo.app.data.CalendarGrid.step(cursor, cal.mode, -1)) }
    RbButton(Ic.chevronRight, m) { show(com.notivelo.app.data.CalendarGrid.step(cursor, cal.mode, 1)) }
    RbSeparator(m)
    RbButton(Ic.calendarRange, m, pressed = cal.mode == com.notivelo.app.data.CalendarMode.Week) { actions.setCalendar(cal.copy(mode = com.notivelo.app.data.CalendarMode.Week)) }
    RbButton(Ic.calendarDays, m, pressed = cal.mode == com.notivelo.app.data.CalendarMode.Month) { actions.setCalendar(cal.copy(mode = com.notivelo.app.data.CalendarMode.Month)) }
}
