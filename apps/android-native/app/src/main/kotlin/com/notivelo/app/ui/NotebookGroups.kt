package com.notivelo.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.WsTree
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.pages.canEditNotebook

/**
 * The notebook dropdown (unified workspaces, `unified-dropdown-mobile.png`): every notebook you can see under a header per workspace
 * (collapsible), the lock icon on notebooks only you can open, a check on the open one, and "New notebook" at the bottom of each group
 * (so the workspace is the one clicked), then a divider and "Manage workspaces…" ([onManage]: Settings › Workspaces). Used inside the
 * phone drawer's and the tablet sidebar's notebook menus.
 */
@Composable
fun NotebookGroupsMenu(state: AppState, selectedId: String?, onPick: (String) -> Unit, onNew: (workspaceId: String) -> Unit, onManage: (() -> Unit)? = null, onPlace: ((id: String, index: Int) -> Unit)? = null) {
    val p = pal()
    val collapsed = remember { mutableStateMapOf<String, Boolean>() }
    val groups = state.workspaceTrees
    // Drag to reorder (the web's NotebookGroups.tsx `draggable`): the open workspace's notebooks, when you can edit the open one.
    val reorder = remember { NotebookDragState() }
    val canReorder = onPlace != null && !state.preview && state.canEditNotebook(selectedId)
    reorder.onPlace = { id, at -> onPlace?.invoke(id, at) }
    groups.forEachIndexed { i, g ->
        if (i > 0) Box(Modifier.padding(horizontal = 10.dp, vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border))
        val shut = collapsed[g.workspace.id] == true
        Row(
            Modifier.widthIn(min = 260.dp).height(40.dp).tappable { collapsed[g.workspace.id] = !shut }.padding(start = 16.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            WorkspaceLogo(g.workspace.name, 18.dp, 5.dp, 10f)
            Spacer(Modifier.width(9.dp))
            WText(g.workspace.name.uppercase(), 11.5f, p.textMuted, weight = 600, tracking = 0.04f)
            Spacer(Modifier.width(6.dp))
            LIcon(if (shut) Ic.chevronRight else Ic.chevronDown, 12.dp, p.textMuted)
        }
        if (!shut) {
            val notebooks = sortedNotebooks(g)
            val drag = reorder.takeIf { canReorder && g.workspace.id == state.workspaceId }
            if (drag != null) drag.order = notebooks.map { it.id }
            for (nb in notebooks) {
                Row(
                    Modifier.widthIn(min = 260.dp).fillMaxWidth().height(40.dp).tappable { onPick(nb.id) }.notebookDrag(drag, nb.id, p.accent).padding(start = 16.dp + WorkspaceRowLead, end = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    InitialTile(nb.name, parseHex(nb.color), 18.dp, 5.dp, 10f)
                    Spacer(Modifier.width(10.dp))
                    WText(nb.name, 14.5f, if (nb.id == selectedId) p.text else p.text, Modifier.weight(1f), weight = if (nb.id == selectedId) 600 else 400)
                    if (nb.id in g.onlyMe) {
                        Spacer(Modifier.width(8.dp))
                        LIcon(Ic.lock, 13.dp, p.textMuted)
                    }
                    if (nb.id == selectedId) {
                        Spacer(Modifier.width(10.dp))
                        LIcon(Ic.check, 14.dp, p.accent)
                    }
                }
            }
            if (g.workspace.role != "viewer") {
                Row(
                    Modifier.widthIn(min = 260.dp).fillMaxWidth().height(40.dp).tappable { onNew(g.workspace.id) }.padding(start = 16.dp + WorkspaceRowLead, end = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    LIcon(Ic.bookPlus, 15.dp, p.text2)
                    Spacer(Modifier.width(11.dp))
                    WText("New notebook", 14.5f, p.text2)
                }
            }
        }
    }
    if (onManage != null) {
        Box(Modifier.padding(horizontal = 10.dp, vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border))
        Row(
            Modifier.widthIn(min = 260.dp).fillMaxWidth().height(40.dp).testTag("manage-workspaces").tappable(onManage).padding(start = 16.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LIcon(Ic.settings, 15.dp, p.text2)
            Spacer(Modifier.width(11.dp))
            WText("Manage workspaces…", 14.5f, p.text2)
        }
    }
}

/** The header sits at the left edge; its notebooks and "New notebook" indent this much under it (web: .nb-ws-body). */
val WorkspaceRowLead = 16.dp

/** A workspace's notebooks in the server's order (position, then name). */
fun sortedNotebooks(g: WsTree): List<com.notivelo.core.Notebook> =
    g.tree.notebooks.sortedWith(compareBy<com.notivelo.core.Notebook>({ it.position }, { it.name }))

/** "New notebook" in a workspace: the create dialog, then (online) the Share dialog. */
fun newNotebookDialog(workspaceId: String?) =
    com.notivelo.app.ui.pages.TreeDialog.Create(com.notivelo.app.ui.pages.NodeKind.Notebook, null, null, workspaceId = workspaceId)
