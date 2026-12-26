package com.notivelo.app.ui

import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.isCtrlPressed
import androidx.compose.ui.input.pointer.isMetaPressed
import androidx.compose.ui.input.pointer.isShiftPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import com.notivelo.app.ui.pages.pickedLook
import com.notivelo.app.R
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.core.Notebook
import com.notivelo.core.PageMeta
import com.notivelo.core.Section
import com.notivelo.app.edit.LocalPageActions
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.TreeDialog
import com.notivelo.app.ui.pages.TreeDragState
import com.notivelo.app.ui.pages.TreeMove
import com.notivelo.app.ui.pages.dropMark
import com.notivelo.app.ui.pages.listDrag
import com.notivelo.app.ui.pages.treeDrag

/** A tap that opens the row; a long press (or a right-click) opens the row's options menu (LOOK.md 2.4: long-press = context menu). */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Modifier.rowTap(onClick: () -> Unit, onMenu: (() -> Unit)? = null): Modifier {
    val source = remember { MutableInteractionSource() }
    return combinedClickable(interactionSource = source, indication = null, onClick = onClick, onLongClick = onMenu)
}

/** Row sizes of the sections tree (LOOK.md 4.3): the phone drawer's are bigger and always show the row actions. */
class TreeMetrics(
    val sectionHeight: Dp,
    val pageHeight: Dp,
    val fontSize: Float,
    val actions: Boolean,
) {
    companion object {
        val Phone = TreeMetrics(44.dp, 40.dp, 15f, true)
        val Tablet = TreeMetrics(30.dp, 28.dp, 14f, false)
    }
}

/**
 * The sections of one notebook with their sub-sections and pages (the web's `SectionNode` / `PageRow`).
 * Sections start expanded; only the chevron folds one, a tap on the row opens the section's last page (navState.ts
 * `sectionTarget`; on a phone its list of pages). A long press opens a row's menu (or picks it up to drag). [canEdit] false (a viewer): no "+", no
 * New page rows and no dragging (notesRows.tsx).
 */
@Composable
fun SectionTree(
    index: TreeIndex,
    notebook: Notebook,
    selectedSectionId: String?,
    selectedPageId: String?,
    taskCounts: Map<String, Int>,
    metrics: TreeMetrics,
    onSection: (Section) -> Unit,
    onPage: (PageMeta) -> Unit,
    onNotYet: (String) -> Unit,
    canEdit: Boolean = true,
    /** False while the separate pages panel lists the pages (ui/tablet/PagesPanel.kt): sections only here. */
    pagesInTree: Boolean = true,
    /** The sidebar's drag (shared with the Favourites heading, a drop target); none: the tree's own. */
    dragState: TreeDragState? = null,
) {
    val collapsed = remember(notebook.id) { mutableStateMapOf<String, Boolean>() }
    // The page open in each section: a tap on the section opens it again (else its first page, else the section).
    val shellUi = com.notivelo.app.ui.palette.LocalShellUi.current
    if (selectedPageId != null) androidx.compose.runtime.SideEffect { index.page(selectedPageId)?.let { shellUi.lastPageInSection[it.sectionId] = it.id } }
    val phone = com.notivelo.app.look.LocalPhone.current
    val openSection: (Section) -> Unit = { s ->
        // A phone shows the section's pages; only tapping a page opens one.
        val target = if (phone) null else com.notivelo.app.ui.pages.TreeRules.sectionTarget(index, s, shellUi.lastPageInSection[s.id])
        if (target != null) onPage(target) else onSection(s)
    }
    // Drag to reorder (row 83): a long press picks a row up, letting go makes the Move dialog's move at that place.
    val pages = LocalPageActions.current.pages
    val ownDrag = remember { TreeDragState() }
    val drag = dragState ?: ownDrag
    drag.index = index
    drag.onMove = { m ->
        when (m) {
            is TreeMove.Page -> pages.placePage(m.id, m.sectionId, m.index)
            is TreeMove.Section -> pages.placeSection(m.id, m.notebookId, m.parentId, m.index)
        }
    }
    // Select mode: a drag of one of several picked pages moves them all (the web's multi-page drag).
    drag.picked = com.notivelo.app.ui.pages.LocalPagePicks.current.ids
    drag.onMovePages = { m -> pages.placePages(m.ids, m.sectionId, m.index) }
    drag.badge = com.notivelo.app.ui.pages.LocalDragBadge.current
    Column {
        for (section in index.sections(notebook)) {
            SectionNode(index, section, 0, collapsed, if (canEdit) drag else null, selectedSectionId, selectedPageId, taskCounts, metrics, openSection, onPage, onNotYet, canEdit, pagesInTree)
        }
    }
}

@Composable
private fun SectionNode(
    index: TreeIndex,
    section: Section,
    depth: Int,
    collapsed: MutableMap<String, Boolean>,
    drag: TreeDragState?,
    selectedSectionId: String?,
    selectedPageId: String?,
    taskCounts: Map<String, Int>,
    metrics: TreeMetrics,
    onSection: (Section) -> Unit,
    onPage: (PageMeta) -> Unit,
    onNotYet: (String) -> Unit,
    canEdit: Boolean,
    pagesInTree: Boolean,
) {
    val p = pal()
    val edits = LocalPageActions.current.pages
    val children = index.sections(section)
    val pages = if (pagesInTree) index.pages(section) else emptyList()
    val isCollapsed = collapsed[section.id] == true
    // With the pages panel the open page's section stays selected (its pages are listed next to it).
    val selected = section.id == selectedSectionId && (selectedPageId == null || !pagesInTree)
    val leaf = children.isEmpty() && pages.isEmpty()
    Row(
        Modifier
            .fillMaxWidth()
            .height(metrics.sectionHeight)
            .background(if (selected) p.bgActive else Color.Transparent, RoundedCornerShape(6.dp))
            // Without dragging (a viewer) a long press still opens the row's menu.
            .rowTap({ onSection(section) }, if (drag == null) ({ edits.open(TreeDialog.Menu(NodeKind.Section, section.id)) }) else null)
            .testTag("section-row-${section.id}")
            .treeDrag(drag, NodeKind.Section, section.id) { edits.open(TreeDialog.Menu(NodeKind.Section, section.id)) }
            .dropMark(drag, NodeKind.Section, section.id, p.accent)
            .padding(start = (6 + 14 * depth).dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // The chevron slot (14 wide, the gap after it is part of the target); a tap folds the section, the rest of the row opens it.
        Box(
            Modifier.width(20.dp).fillMaxHeight().tappable { collapsed[section.id] = !isCollapsed },
            contentAlignment = Alignment.CenterStart,
        ) {
            Box(Modifier.size(14.dp), contentAlignment = Alignment.Center) {
                LIcon(Ic.chevronDown, 13.dp, p.textMuted, Modifier.rotate(if (isCollapsed) -90f else 0f))
            }
        }
        Box(Modifier.size(width = 4.dp, height = 14.dp).background(parseHex(section.color), RoundedCornerShape(2.dp)))
        Spacer(Modifier.width(6.dp))
        WText(
            section.name, metrics.fontSize,
            if (selected) p.accent else p.text2,
            Modifier.weight(1f),
            weight = if (selected) 600 else 400,
        )
        if (metrics.actions) {
            if (canEdit) {
                RowAction(Ic.plus, 15.dp, stringResource(R.string.sidebar_newPage)) { edits.newPage(section.id) }
                Spacer(Modifier.width(13.dp))
            }
            RowAction(Ic.ellipsis, 15.dp, stringResource(R.string.sidebar_sectionOptions)) { edits.open(TreeDialog.Menu(NodeKind.Section, section.id)) }
            Spacer(Modifier.width(11.dp))
        }
    }
    if (!isCollapsed) {
        Row(
            Modifier
                .padding(start = 18.dp)
                .fillMaxWidth()
                .height(IntrinsicSize.Min),
        ) {
            Box(Modifier.width(1.dp).fillMaxHeight().background(p.border))
            Column(Modifier.padding(start = 4.dp).fillMaxWidth()) {
                for (child in children) {
                    SectionNode(index, child, depth + 1, collapsed, drag, selectedSectionId, selectedPageId, taskCounts, metrics, onSection, onPage, onNotYet, canEdit, pagesInTree)
                }
                for (page in pages) {
                    PageRow(page, depth, page.id == selectedPageId, taskCounts[page.id] ?: 0, metrics, { onPage(page) }, onNotYet, drag)
                }
                if (leaf && canEdit && pagesInTree) {
                    NewPageRow(depth, metrics) { edits.newPage(section.id) }
                }
            }
        }
    }
}

@Composable
private fun RowAction(icon: Int, size: Dp, label: String, tag: String? = null, onClick: () -> Unit) {
    val p = pal()
    Box(Modifier.size(24.dp).tappable(onClick).semantics { contentDescription = label }.then(if (tag != null) Modifier.testTag(tag) else Modifier), contentAlignment = Alignment.Center) {
        LIcon(icon, size, p.text2)
    }
}

@Composable
fun PageRow(
    page: PageMeta,
    depth: Int,
    selected: Boolean,
    openTasks: Int,
    metrics: TreeMetrics,
    onClick: () -> Unit,
    onNotYet: (String) -> Unit,
    drag: TreeDragState? = null,
    /** A flat list's drag instead (Favourites, the pages panel). */
    listDrag: com.notivelo.app.ui.pages.ListDragState? = null,
) {
    val p = pal()
    val edits = LocalPageActions.current.pages
    // Select mode: a tap picks the page (or lets it go) instead of opening it.
    val picks = com.notivelo.app.ui.pages.LocalPagePicks.current
    val picked = page.id in picks.ids
    // A mouse: Ctrl-click picks the page or lets it go, Shift-click picks the range from the last one (treeDnd.ts `selectPageClick`).
    val rows = com.notivelo.app.ui.pages.LocalPageRows.current
    val token = remember { Any() }
    val keys = remember { BooleanArray(2) }
    DisposableEffect(token) { onDispose { rows.forget(token) } }
    Row(
        Modifier
            .fillMaxWidth()
            .height(metrics.pageHeight)
            .background(if (selected) p.bgActive else Color.Transparent, RoundedCornerShape(6.dp))
            .pickedLook(picked, p.bgActive, p.accent)
            .semantics { this.selected = picked }
            .onGloballyPositioned { rows.put(token, page.id, it.boundsInRoot()) }
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        val e = awaitPointerEvent(PointerEventPass.Initial)
                        if (e.changes.any { it.changedToDownIgnoreConsumed() }) {
                            keys[0] = runCatching { e.keyboardModifiers.isCtrlPressed || e.keyboardModifiers.isMetaPressed }.getOrDefault(false)
                            keys[1] = runCatching { e.keyboardModifiers.isShiftPressed }.getOrDefault(false)
                        }
                    }
                }
            }
            .rowTap({
                when {
                    keys[1] -> edits.clickPages(page.id, true, rows.around(token))
                    keys[0] -> edits.clickPages(page.id, false, emptyList())
                    picks.selecting -> edits.pickPage(page.id)
                    else -> onClick()
                }
            }, if (drag == null && listDrag == null) ({ edits.open(TreeDialog.Menu(NodeKind.Page, page.id)) }) else null)
            .testTag("page-row-${page.id}")
            .treeDrag(drag, NodeKind.Page, page.id) { edits.open(TreeDialog.Menu(NodeKind.Page, page.id)) }
            .dropMark(drag, NodeKind.Page, page.id, p.accent)
            .listDrag(listDrag, page.id, p.accent) { edits.open(TreeDialog.Menu(NodeKind.Page, page.id)) }
            .padding(start = (6 + 14 * (depth + 1) + 20).dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(14.dp), contentAlignment = Alignment.Center) {
            val icon = page.icon
            when {
                page.locked -> LIcon(Ic.lock, 14.dp, p.textMuted)
                !icon.isNullOrEmpty() -> WText(icon, 13f, p.text, lineHeight = 1f)
                else -> LIcon(Ic.fileText, 14.dp, p.textMuted)
            }
        }
        Spacer(Modifier.width(6.dp))
        WText(
            page.title.ifEmpty { "Untitled" }, metrics.fontSize,
            if (selected) p.accent else p.text2,
            Modifier.weight(1f),
            weight = if (selected) 500 else 400,
        )
        if (openTasks > 0 && !metrics.actions) {
            Row(
                Modifier.alpha(0.8f).padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                LIcon(Ic.circleCheck, 11.dp, p.textMuted)
                WText(openTasks.toString(), 11f, p.textMuted, lineHeight = 1f)
            }
        }
        if (metrics.actions) {
            RowAction(Ic.ellipsis, 15.dp, stringResource(R.string.sidebar_pageOptions), "page-more-${page.id}") { edits.open(TreeDialog.Menu(NodeKind.Page, page.id)) }
            Spacer(Modifier.width(11.dp))
        }
    }
}

@Composable
private fun NewPageRow(depth: Int, metrics: TreeMetrics, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(metrics.pageHeight)
            .tappable(onClick)
            .padding(start = (6 + 14 * (depth + 1) + 20).dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        LIcon(Ic.plus, 14.dp, p.textMuted)
        WText("New page", metrics.fontSize, p.textMuted)
    }
}
