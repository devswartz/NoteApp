package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable

/**
 * Workspace chips (unified workspaces, `task-filter-mobile.png`): "All workspaces" then one chip per workspace; tapping a workspace
 * turns it on or off (several can be on; none on is All). Hidden with a single workspace.
 */
@Composable
fun WorkspaceChips(state: AppState, on: Set<String>, modifier: Modifier = Modifier, onChange: (Set<String>) -> Unit) {
    if (state.workspaces.size < 2) return
    Row(modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        WsChip(androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.tasks_workspaces_all), on.isEmpty()) { onChange(emptySet()) }
        for (w in state.workspaces) {
            val active = w.id in on
            WsChip(w.name, active, w.id) {
                val next = if (active) on - w.id else on + w.id
                onChange(if (next.size == state.workspaces.size) emptySet() else next)
            }
        }
    }
}

@Composable
private fun WsChip(label: String, active: Boolean, workspaceId: String? = null, onClick: () -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier
            .height(32.dp)
            .background(if (active) p.accentSoft else Color.Transparent, shape)
            .border(1.dp, if (active) p.accent.copy(alpha = 0.35f) else p.border, shape)
            .tappable(onClick)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (active) LIcon(Ic.check, 14.dp, p.accent)
        if (workspaceId != null) com.notivelo.app.ui.WorkspaceIcon(workspaceId, 16.dp)
        WText(label, 13.5f, if (active) p.accent else p.text, weight = 500, lineHeight = 1f, maxLines = 1)
    }
}

/** The small workspace label on a task row when several workspaces show. */
@Composable
fun WorkspaceTag(name: String) {
    val p = pal()
    if (name.isEmpty()) return
    Row(Modifier.height(20.dp).background(p.accentSoft, RoundedCornerShape(5.dp)).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        WText(name, 12f, p.text2, weight = 500, lineHeight = 1f, maxLines = 1)
    }
}
