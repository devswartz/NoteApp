package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.Tab
import com.notivelo.app.data.TaskList
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.ui.tappable
import com.notivelo.core.SavedViewInfo
import com.notivelo.app.data.TasksAcross
import androidx.compose.ui.res.stringResource
import com.notivelo.app.R

/** The workspace a new view can be shared in: the single selected workspace (else the focused one) when you own or run it there. */
fun AppState.shareTarget(): com.notivelo.core.Workspace? {
    val ws = workspaceNamed(selectedWorkspaces.singleOrNull() ?: workspaceId)
    return ws?.takeIf { TasksAcross.canShareIn(it) }
}

/** Owners and admins of a workspace can share views in it. */
fun AppState.canShareViews(): Boolean = shareTarget() != null

/** The views listed now: every personal view, and the shared views of the workspaces in the filter. */
fun AppState.listedViews(): List<SavedViewInfo> = savedViews.filter { TasksAcross.listed(it, taskWorkspaces) }

/** The saved view on screen: the one that was opened, else one whose list and setup match exactly (never a list with nothing changed). */
fun AppState.currentView(): SavedViewInfo? {
    savedViews.firstOrNull { it.id == openViewId && ViewQuery.baseOf(it.queryJson) == taskList }?.let { return it }
    if (ViewQuery.isPlain(taskView, taskList)) return null
    return listedViews().firstOrNull { !viewEdited(it) }
}

/** What is on screen differs from what the view saved: its list, its filters, its workspaces, or list / calendar (week / month). */
fun AppState.viewEdited(v: SavedViewInfo): Boolean =
    ViewQuery.baseOf(v.queryJson) != taskList ||
        !ViewQuery.same(ViewQuery.decode(v.queryJson), taskView) ||
        TasksAcross.scopeDiffers(v, taskWorkspaces, workspaces) ||
        TasksAcross.presentationDiffers(v, tasksCalendar, calendar.mode)

/**
 * "Save view": a name (1 to 60 characters) and, for owners and admins of the workspace in hand, "Share in <Workspace>"; when several
 * workspaces are selected it says that sharing limits the view to that one (`tasks.views.shareNarrows`).
 */
@Composable
fun SaveViewDialog(state: AppState, onSave: (String, String?) -> Unit, onDismiss: () -> Unit) {
    val p = pal()
    var name by remember { mutableStateOf("") }
    var shared by remember { mutableStateOf(false) }
    val target = state.shareTarget()
    PickerDialog("Save view", onDismiss) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val shape = RoundedCornerShape(8.dp)
            BasicTextField(
                value = name, onValueChange = { name = it.take(60) },
                singleLine = true,
                textStyle = WebType.style(16f, 400, 1.3f).copy(color = p.text),
                cursorBrush = SolidColor(p.accent),
                modifier = Modifier.fillMaxWidth().background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(12.dp),
                decorationBox = { inner ->
                    Box {
                        if (name.isEmpty()) WText("View name", 16f, p.textPlaceholder, lineHeight = 1.3f)
                        inner()
                    }
                },
            )
            if (target != null) {
                Row(Modifier.fillMaxWidth().tappable { shared = !shared }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    val box = RoundedCornerShape(4.dp)
                    Box(
                        Modifier.size(18.dp).background(if (shared) p.accentSolid else Color.Transparent, box).border(1.dp, if (shared) p.accentSolid else p.borderStrong, box),
                        contentAlignment = Alignment.Center,
                    ) { if (shared) LIcon(Ic.check, 13.dp, p.textOnAccent) }
                    WText(stringResource(R.string.android_tasks_shareIn, target.name), 14f, p.text, lineHeight = 1.3f)
                }
                if (shared && state.selectedWorkspaces.size > 1) {
                    WText(stringResource(R.string.tasks_views_shareNarrows, target.name), 13f, p.textMuted, lineHeight = 1.4f, maxLines = 3)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Spacer(Modifier.weight(1f))
                PickerButton("Cancel", false, onClick = onDismiss)
                PickerButton("Save", true, enabled = name.isNotBlank()) { onSave(name.trim(), if (shared) target?.id else null) }
            }
        }
    }
}

/** The Tasks panel's VIEWS group: "My views" (always), then "Shared in <Workspace>" for the workspaces in the filter, then "New view". */
@Composable
fun SavedViewRows(state: AppState, actions: ShellActions, onPicked: () -> Unit) {
    val p = pal()
    var saving by remember { mutableStateOf(false) }
    val current = state.currentView()
    val sections = TasksAcross.sections(state.savedViews, state.taskWorkspaces, state.workspaces)
    for (sec in sections) {
        if (sec.workspaceId != null || sections.size > 1) {
            val title = if (sec.workspaceId == null) stringResource(R.string.tasks_views_mine) else stringResource(R.string.tasks_views_sharedIn, sec.workspaceName)
            WText(title, 12f, p.textMuted, Modifier.padding(start = 10.dp, top = 6.dp).height(22.dp), weight = 500, lineHeight = 1.3f, maxLines = 1)
        }
        for (v in sec.views) {
            val active = state.tab == Tab.Tasks && current?.id == v.id
            Row(
                Modifier.fillMaxWidth().height(32.dp)
                    .background(if (active) p.bgActive else Color.Transparent, RoundedCornerShape(7.dp))
                    .tappable { actions.openSavedView(v.id); onPicked() }
                    .padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                LIcon(if (v.presentation == com.notivelo.core.SavedViewPresentation.CALENDAR) Ic.calendarDays else Ic.bookmark, 15.dp, if (active) p.accent else p.text2)
                WText(v.name, 14f, if (active) p.accent else p.text2, Modifier.weight(1f), weight = 500, lineHeight = 1.3f)
                if (v.sharedWorkspaceId != null) LIcon(Ic.users, 13.dp, p.textMuted)
            }
        }
    }
    Row(
        Modifier.fillMaxWidth().height(32.dp).tappable { saving = true }.padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        LIcon(Ic.plus, 16.dp, p.text2)
        WText("New view", 14f, p.text2, weight = 500, lineHeight = 1.3f)
    }
    if (saving) {
        SaveViewDialog(state, { name, shareIn ->
            saving = false
            actions.saveView(name, shareIn)
            onPicked()
        }) { saving = false }
    }
}

/**
 * The Tasks ribbon's Views group: Saved views (My views, then Shared in X; for the open view "Update" when what is on screen changed,
 * and "Delete") and Save view (when what is on screen differs from how the list starts and is not a saved view yet).
 */
@Composable
fun SavedViewButtons(
    state: AppState,
    actions: ShellActions,
    button: @Composable (icon: Int, enabled: Boolean, pressed: Boolean, caret: Boolean, onClick: () -> Unit) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val current = state.currentView()
    val sections = TasksAcross.sections(state.savedViews, state.taskWorkspaces, state.workspaces)
    Box {
        button(Ic.bookmark, true, current != null, true) { open = true }
        Menu(open, { open = false }) {
            if (sections.all { it.views.isEmpty() }) MenuRow("No saved views yet", false) { open = false }
            for (sec in sections) {
                if (sec.views.isEmpty()) continue
                val title = if (sec.workspaceId == null) stringResource(R.string.tasks_views_mine) else stringResource(R.string.tasks_views_sharedIn, sec.workspaceName)
                WText(title, 12f, pal().textMuted, Modifier.padding(horizontal = 12.dp, vertical = 4.dp), weight = 500, lineHeight = 1.3f, maxLines = 1)
                for (v in sec.views) MenuRow(v.name, v.id == current?.id, icon = if (v.id == current?.id) Ic.check else Ic.bookmark) {
                    open = false
                    actions.openSavedView(v.id)
                }
            }
            if (current != null && current.canEdit) {
                Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(pal().border))
                if (state.viewEdited(current)) MenuRow("Update “${current.name}”", false) {
                    open = false
                    actions.updateSavedView(current.id)
                }
                MenuRow("Delete “${current.name}”", false, danger = true) {
                    open = false
                    actions.deleteSavedView(current.id)
                }
            }
        }
    }
    button(Ic.bookmarkPlus, current == null && !ViewQuery.isPlain(state.taskView, state.taskList), false, false) { saving = true }
    if (saving) SaveViewDialog(state, { name, shareIn -> saving = false; actions.saveView(name, shareIn) }) { saving = false }
}
