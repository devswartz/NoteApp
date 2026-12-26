package com.notivelo.app.ui.tablet

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.Tab
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.PageRow
import com.notivelo.app.ui.TreeMetrics
import com.notivelo.app.ui.pages.DropZone
import com.notivelo.app.ui.pages.ListDragState
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.TreeDragState
import com.notivelo.app.ui.pages.TreeDrop
import com.notivelo.app.ui.pages.TreeMove
import com.notivelo.app.ui.pages.canEditSection
import com.notivelo.app.ui.palette.LocalShellUi
import com.notivelo.app.ui.rightRule
import com.notivelo.app.ui.tappable
import com.notivelo.core.PageMeta
import com.notivelo.core.Section

/**
 * The separate pages panel (NotesPanel.tsx `PagesPanel`, Sidebar.tsx `FOLD_QUERY`): from 1200 dp wide, while Settings > Appearance >
 * "Show pages in a separate panel" is on (the default), Notes shows the selected section's pages in a 200 dp panel next to the sidebar,
 * and the sidebar's tree lists sections only. Narrower windows, phones and the switch off fold the pages under their sections.
 */
object PagesPanelRules {
    /** The web's `PAGES_DEFAULT` width. */
    val WIDTH: Dp = 200.dp

    /** Windows narrower than this fold the pages into the tree (the web's `(max-width: 1199px)`). */
    val MIN_WINDOW: Dp = 1200.dp

    /** The sort menu: key and label (the web's `pageSort`). */
    val SORTS = listOf("manual" to "Manual order", "title" to "Title", "updated" to "Last edited")

    /** Whether the panel shows: the setting [on], a wide window, and the Notes view (not Tasks, Calendar or Settings). */
    fun shows(state: AppState, width: Dp, on: Boolean): Boolean =
        on && width >= MIN_WINDOW && state.tab == Tab.Notes && state.settings == null && state.membersScreen == null

    fun sorted(pages: List<PageMeta>, sort: String): List<PageMeta> = when (sort) {
        "title" -> pages.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.title.ifEmpty { "Untitled" } })
        "updated" -> pages.sortedByDescending { it.updatedAt }
        else -> pages
    }

    /** Pages are dragged only by someone who can edit, in manual order (NotesPanel.tsx `draggable={sort === 'manual'}`). */
    fun draggable(canEdit: Boolean, sort: String): Boolean = canEdit && sort == "manual"

    /** A page let go on the top or bottom half of another row of the panel: before or after it (null: nothing changes). */
    fun drop(index: TreeIndex, id: String, target: String, after: Boolean): TreeMove.Page? =
        TreeDrop.resolve(index, NodeKind.Page, id, NodeKind.Page, target, if (after) DropZone.After else DropZone.Before) as? TreeMove.Page

    /** Several picked pages let go on a row of the panel, or below the last row: kept together, before or after it, or at the end. */
    fun dropSeveral(index: TreeIndex, ids: List<String>, target: String, after: Boolean): com.notivelo.app.ui.pages.PagesDrop.Move? =
        com.notivelo.app.ui.pages.PagesDrop.resolve(index, ids, NodeKind.Page, target, if (after) DropZone.After else DropZone.Before)

    fun dropSeveralAtEnd(index: TreeIndex, ids: List<String>, section: Section): com.notivelo.app.ui.pages.PagesDrop.Move? =
        com.notivelo.app.ui.pages.PagesDrop.resolve(index, ids, NodeKind.Section, section.id, DropZone.Into)

    /** A page let go below the last row: the end of the section (null when it is the last one already). */
    fun dropAtEnd(index: TreeIndex, id: String, section: Section): TreeMove.Page? =
        TreeDrop.resolve(index, NodeKind.Page, id, NodeKind.Section, section.id, DropZone.Into) as? TreeMove.Page

    /**
     * The open section (opening a page makes its section the open one), else the open page's section, else the first section
     * of the notebook the sidebar shows. The open section comes first: when the open page is moved to another section the
     * panel stays on the section it came from, as the tree does (the web's pane pin).
     */
    fun section(state: AppState, index: TreeIndex): Section? {
        index.section(state.sectionId)?.let { return it }
        index.page(state.pageId)?.let { p -> index.section(p.sectionId)?.let { return it } }
        val nb = index.resolveNotebook(state.notebookId) ?: return null
        return index.sections(nb).firstOrNull()
    }
}

@Composable
fun PagesPanel(state: AppState, index: TreeIndex, actions: ShellActions, treeDrag: TreeDragState? = null) {
    val p = pal()
    val ui = LocalShellUi.current
    val section = PagesPanelRules.section(state, index)
    val canEdit = section != null && state.canEditSection(section.id)
    val sort = ui.pageSort
    // Drag to reorder (manual order only), and out to a section or the Favourites heading of the sidebar ([treeDrag]).
    val panelDrag = remember { ListDragState() }
    panelDrag.tree = treeDrag
    // Select mode: a drag of one of several picked pages carries them all (the web's multi-page drag), with the "3 pages" badge.
    val picked = state.pages.selectedPages
    panelDrag.carried = { com.notivelo.app.ui.pages.PagesDrop.carried(index, picked, it) }
    panelDrag.badge = com.notivelo.app.ui.pages.LocalDragBadge.current
    panelDrag.onDrop = { id, target, after ->
        val several = com.notivelo.app.ui.pages.PagesDrop.carried(index, picked, id)
        if (several.size > 1) PagesPanelRules.dropSeveral(index, several, target, after)?.let { actions.pages.placePages(it.ids, it.sectionId, it.index) }
        else PagesPanelRules.drop(index, id, target, after)?.let { actions.pages.placePage(it.id, it.sectionId, it.index) }
    }
    panelDrag.onDropEnd = { id ->
        val several = com.notivelo.app.ui.pages.PagesDrop.carried(index, picked, id)
        if (several.size > 1) section?.let { s -> PagesPanelRules.dropSeveralAtEnd(index, several, s) }?.let { actions.pages.placePages(it.ids, it.sectionId, it.index) }
        else section?.let { s -> PagesPanelRules.dropAtEnd(index, id, s) }?.let { actions.pages.placePage(it.id, it.sectionId, it.index) }
    }
    var sortOpen by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().fillMaxHeight().background(p.bgSidebar).rightRule(p.border)) {
        Row(
            Modifier.fillMaxWidth().height(52.dp).padding(start = 12.dp, end = 8.dp, top = 10.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (section != null) {
                Box(Modifier.size(width = 4.dp, height = 14.dp).background(parseHex(section.color), RoundedCornerShape(2.dp)))
                Spacer(Modifier.width(8.dp))
            }
            WText(section?.name ?: "Pages", 14f, p.text, Modifier.weight(1f), weight = 650)
            if (section != null) {
                val sortLabel = stringResource(R.string.sidebar_sortPages)
                Box {
                    Box(Modifier.size(24.dp).tappable { sortOpen = true }.semantics { contentDescription = sortLabel }, contentAlignment = Alignment.Center) {
                        LIcon(Ic.arrowUpDown, 15.dp, p.text2)
                    }
                    Menu(sortOpen, { sortOpen = false }) {
                        for ((key, label) in PagesPanelRules.SORTS) {
                            MenuRow(label, key == sort, icon = if (key == sort) Ic.check else null) {
                                sortOpen = false
                                ui.changePageSort(key)
                            }
                        }
                    }
                }
                if (canEdit) {
                    // Select / Done: pick several pages to move together (Apple's PagesPanel.swift).
                    val selecting = state.pages.selecting
                    Box(Modifier.height(24.dp).tappable { actions.pages.togglePageSelect(null) }.padding(horizontal = 6.dp).testTag("pages-select"), contentAlignment = Alignment.Center) {
                        WText(if (selecting) "Done" else "Select", 13f, p.accent, weight = 500, lineHeight = 1f)
                    }
                    val newLabel = stringResource(R.string.sidebar_newPage)
                    Box(Modifier.size(24.dp).tappable { actions.pages.newPage(section.id) }.semantics { contentDescription = newLabel }, contentAlignment = Alignment.Center) {
                        LIcon(Ic.filePlus, 15.dp, p.text2)
                    }
                }
            }
        }
        Column(Modifier.weight(1f).fillMaxWidth().onGloballyPositioned { panelDrag.registerArea(it.boundsInRoot()) }.verticalScroll(rememberScrollState()).padding(start = 8.dp, end = 8.dp, bottom = 16.dp)) {
            if (section != null) {
                val pages = PagesPanelRules.sorted(index.pages(section), sort)
                val drag = if (PagesPanelRules.draggable(canEdit, sort)) panelDrag else null
                for (page in pages) PanelPage(state, page, actions, drag)
                // Only the section's own pages: its subsections are in the section tree, not repeated here (as in OneNote).
                if (pages.isEmpty()) {
                    WText(stringResource(R.string.sidebar_noPagesYet), 12.5f, p.textMuted, Modifier.padding(start = 6.dp, top = 8.dp), lineHeight = 1.4f, maxLines = 3)
                    if (canEdit) {
                        val shape = RoundedCornerShape(7.dp)
                        Row(
                            Modifier.padding(start = 6.dp, top = 10.dp).height(28.dp).border(1.dp, p.border, shape)
                                .tappable { actions.pages.newPage(section.id) }.padding(horizontal = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            LIcon(Ic.plus, 14.dp, p.text)
                            WText(stringResource(R.string.sidebar_newPage), 13f, p.text, weight = 500, lineHeight = 1f)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PanelPage(state: AppState, page: PageMeta, actions: ShellActions, drag: ListDragState?) {
    // Long press: the page's menu, or (with [drag]) picks the row up.
    PageRow(page, -1, page.id == state.pageId, state.taskCounts[page.id] ?: 0, TreeMetrics.Tablet, { actions.openPage(page.id) }, {}, listDrag = drag)
}
