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
import com.notivelo.core.TaskViewInfo

/** Owners and admins can share a view with everyone. */
fun AppState.canShareViews(): Boolean = workspace?.role == "owner" || workspace?.role == "admin"

/** The saved view All tasks shows: the one it was opened from, else one the filters match exactly (never "nothing set"). */
fun AppState.currentView(): TaskViewInfo? {
    if (taskList != TaskList.All) return null
    savedViews.firstOrNull { it.id == openViewId }?.let { return it }
    if (ViewQuery.isPlain(taskView)) return null
    return savedViews.firstOrNull { ViewQuery.same(ViewQuery.decode(it.queryJson, taskView), taskView) }
}

/** The open view's filters differ from what it saved. */
fun AppState.viewEdited(v: TaskViewInfo): Boolean = !ViewQuery.same(ViewQuery.decode(v.queryJson, taskView), taskView)

/** "Save view": a name (1 to 60 characters) and, for owners and admins, "Share with the workspace". */
@Composable
fun SaveViewDialog(canShare: Boolean, onSave: (String, Boolean) -> Unit, onDismiss: () -> Unit) {
    val p = pal()
    var name by remember { mutableStateOf("") }
    var shared by remember { mutableStateOf(false) }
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
            if (canShare) {
                Row(Modifier.fillMaxWidth().tappable { shared = !shared }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    val box = RoundedCornerShape(4.dp)
                    Box(
                        Modifier.size(18.dp).background(if (shared) p.accentSolid else Color.Transparent, box).border(1.dp, if (shared) p.accentSolid else p.borderStrong, box),
                        contentAlignment = Alignment.Center,
                    ) { if (shared) LIcon(Ic.check, 13.dp, p.textOnAccent) }
                    WText("Share with the workspace", 14f, p.text, lineHeight = 1.3f)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Spacer(Modifier.weight(1f))
                PickerButton("Cancel", false, onClick = onDismiss)
                PickerButton("Save", true, enabled = name.isNotBlank()) { onSave(name.trim(), shared) }
            }
        }
    }
}

/** The Tasks panel's VIEWS group: the saved views (Bookmark), then "New view" (saves the current filters). */
@Composable
fun SavedViewRows(state: AppState, actions: ShellActions, onPicked: () -> Unit) {
    val p = pal()
    var saving by remember { mutableStateOf(false) }
    val current = state.currentView()
    for (v in state.savedViews) {
        val active = state.tab == Tab.Tasks && current?.id == v.id
        Row(
            Modifier.fillMaxWidth().height(32.dp)
                .background(if (active) p.bgActive else Color.Transparent, RoundedCornerShape(7.dp))
                .tappable { actions.openSavedView(v.id); onPicked() }
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            LIcon(Ic.bookmark, 15.dp, if (active) p.accent else p.text2)
            WText(v.name, 14f, if (active) p.accent else p.text2, Modifier.weight(1f), weight = 500, lineHeight = 1.3f)
            if (v.shared) LIcon(Ic.users, 13.dp, p.textMuted)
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
        SaveViewDialog(state.canShareViews(), { name, shared ->
            saving = false
            actions.saveView(name, shared)
            onPicked()
        }) { saving = false }
    }
}

/**
 * The Tasks ribbon's Views group: Saved views (the list; for the open view "Update" when its filters changed, and "Delete")
 * and Save view (All tasks, when the filters are not a saved view yet).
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
    Box {
        button(Ic.bookmark, true, current != null, true) { open = true }
        Menu(open, { open = false }) {
            if (state.savedViews.isEmpty()) MenuRow("No saved views yet", false) { open = false }
            for (v in state.savedViews) MenuRow(v.name, v.id == current?.id, icon = if (v.id == current?.id) Ic.check else Ic.bookmark) {
                open = false
                actions.openSavedView(v.id)
            }
            if (current != null) {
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
    button(Ic.bookmarkPlus, state.taskList == TaskList.All && current == null && !ViewQuery.isPlain(state.taskView), false, false) { saving = true }
    if (saving) SaveViewDialog(state.canShareViews(), { name, shared -> saving = false; actions.saveView(name, shared) }) { saving = false }
}
