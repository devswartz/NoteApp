package com.notivelo.app.ui.phone

import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.NotebookOpen
import com.notivelo.app.ui.pages.canEditNotebook
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.InitialTile
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.SecondaryButton
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.pages.pickedLook
import com.notivelo.app.ui.tappable
import com.notivelo.core.Notebook
import com.notivelo.core.PageMeta
import com.notivelo.core.Section

/** The Notes tab: notebooks, then a notebook's sections, then a section's pages, then the page. */
@Composable
fun NotesContent(state: AppState, index: TreeIndex?, actions: ShellActions, onNotYet: (String) -> Unit, scrollPx: Int = 0) {
    val page = index?.page(state.pageId)
    val notebook = index?.notebook(state.phoneNotebookId)
    // The drill-down is phoneNotebookId; sectionId alone (the drawer's highlight) leaves the list behind the drawer.
    val section = if (notebook != null) index?.section(state.sectionId) else null
    when {
        page != null && index != null -> com.notivelo.app.ui.page.PageScreen(state, page, index, phone = true, scrollPx = scrollPx)
        section != null && index != null -> SectionScreen(index, section, state, actions, onNotYet)
        notebook != null && index != null -> NotebookScreen(index, notebook, state, actions, onNotYet, state.canEditNotebook(notebook.id))
        else -> NotebooksScreen(state, index, state.treeLoading, actions) { com.notivelo.app.ui.workspace.SharedWithMeGroup(state, actions, true) }
    }
}

/** The list shell of a Notes screen: 16 dp gutters, scrolls, room for the Add task button. */
@Composable
private fun Screen(content: @Composable () -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 24.dp, bottom = 96.dp),
    ) { content() }
}

@Composable
private fun NotebooksScreen(state: com.notivelo.app.data.AppState, index: TreeIndex?, loading: Boolean, actions: ShellActions, shared: @Composable () -> Unit) {
    val p = pal()
    Screen {
        WText("Notes", 24f, p.text, weight = 700, lineHeight = 1.25f, tracking = -0.02f)
        Spacer(Modifier.height(22.dp))
        PhoneFavouritesGroup(state, index, actions)
        val notebooks = index?.notebooks.orEmpty()
        if (notebooks.isEmpty() && state.workspaceTrees.isEmpty()) {
            if (!loading) WText("No notebooks yet.", 15f, p.textMuted, lineHeight = 1.5f)
        } else {
            // Unified workspaces: one group per workspace, "New notebook" at the bottom of each (the workspace is the one tapped).
            val groups = state.workspaceTrees.ifEmpty { listOf(com.notivelo.app.data.WsTree(state.workspace ?: com.notivelo.core.Workspace("", "My notebooks", "member", ""), state.tree ?: com.notivelo.core.Tree(emptyList(), emptyList(), emptyList()))) }
            groups.forEachIndexed { i, g ->
                if (i > 0) Spacer(Modifier.height(22.dp))
                androidx.compose.foundation.layout.Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    com.notivelo.app.ui.WorkspaceIcon(g.workspace.id, 22.dp)
                    Spacer(Modifier.width(8.dp))
                    WText(g.workspace.name, 15f, p.text, weight = 700, lineHeight = 1.45f)
                }
                Spacer(Modifier.height(4.dp))
                Column(Modifier.fillMaxWidth().hairline(p.border, top = true)) {
                    for (nb in com.notivelo.app.ui.sortedNotebooks(g)) NotebookRow(nb, nb.id in g.onlyMe) { actions.openPhoneNotebook(nb.id) }
                    if (g.workspace.role != "viewer" && g.workspace.id.isNotEmpty()) NewNotebookRow { actions.pages.open(com.notivelo.app.ui.newNotebookDialog(g.workspace.id)) }
                }
            }
        }
        shared()
    }
}

@Composable
private fun NewNotebookRow(onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(44.dp)
            .hairline(p.border)
            .tappable(onClick)
            .padding(start = 12.dp, end = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LIcon(Ic.bookPlus, 18.dp, p.text2)
        Spacer(Modifier.width(14.dp))
        WText("New notebook", 16f, p.text2, Modifier.weight(1f))
    }
}

@Composable
private fun NotebookRow(nb: Notebook, onlyMe: Boolean, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(44.dp)
            .hairline(p.border)
            .tappable(onClick)
            .testTag("notebook-${nb.id}")
            .padding(start = 12.dp, end = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        InitialTile(nb.name, parseHex(nb.color), 22.dp, 6.dp, 12f)
        Spacer(Modifier.width(12.dp))
        WText(nb.name, 16f, p.text, Modifier.weight(1f))
        if (onlyMe) {
            LIcon(Ic.lock, 14.dp, p.textMuted)
            Spacer(Modifier.width(12.dp))
        }
        LIcon(Ic.chevronRight, 16.dp, p.textMuted)
    }
}

@Composable
private fun BackLink(onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier.height(36.dp).tappable(onClick).testTag("phone-back-link"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        LIcon(Ic.chevronLeft, 16.dp, p.accent)
        WText("Back", 15f, p.accent, weight = 500)
    }
}

@Composable
private fun NotebookScreen(index: TreeIndex, notebook: Notebook, state: AppState, actions: ShellActions, onNotYet: (String) -> Unit, canEdit: Boolean) {
    val p = pal()
    Column(Modifier.fillMaxSize().padding(top = 20.dp).padding(horizontal = 16.dp)) {
        BackLink { actions.back() }
        Spacer(Modifier.height(12.dp))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            InitialTile(notebook.name, parseHex(notebook.color), 28.dp, 7.dp, 14f)
            Spacer(Modifier.width(10.dp))
            WText(notebook.name, 22f, p.text, Modifier.weight(1f), weight = 700, tracking = -0.02f)
            // Viewers can't add sections or pages (notesRows.tsx).
            if (canEdit) SecondaryButton("New section", Ic.plus, { actions.pages.open(com.notivelo.app.ui.pages.TreeDialog.Create(com.notivelo.app.ui.pages.NodeKind.Section, notebook.id, null)) })
        }
        Spacer(Modifier.height(18.dp))
        // The page last open here, unless it was deleted or moved to another notebook.
        NotebookOpen.LastPage.target(index, notebook.id, state.lastPages)?.let { last ->
            Column(Modifier.fillMaxWidth().hairline(p.border, top = true)) {
                ContinueRow(last) { actions.openPage(last.id) }
            }
            Spacer(Modifier.height(18.dp))
        }
        val sections = index.sections(notebook)
        if (sections.isEmpty()) {
            WText("No sections in this notebook.", 15f, p.textMuted, lineHeight = 1.5f)
        } else {
            Column(Modifier.fillMaxWidth().hairline(p.border, top = true).verticalScroll(rememberScrollState())) {
                for (s in sections) SectionRow(s, index, 0) { actions.openSection(it.id) }
            }
        }
    }
}

@Composable
private fun ContinueRow(page: PageMeta, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(44.dp)
            .hairline(p.border)
            .tappable(onClick)
            .testTag("continue-row")
            .padding(start = 12.dp, end = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) {
            val icon = page.icon
            if (!icon.isNullOrEmpty()) WText(icon, 15f, p.text, lineHeight = 1f) else LIcon(Ic.fileText, 16.dp, p.textMuted)
        }
        Spacer(Modifier.width(12.dp))
        WText("Continue: ${page.title.ifEmpty { "Untitled" }}", 16f, p.text, Modifier.weight(1f))
        LIcon(Ic.chevronRight, 16.dp, p.textMuted)
    }
}

@Composable
private fun SectionRow(section: Section, index: TreeIndex, depth: Int, onClick: (Section) -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(44.dp)
            .hairline(p.border)
            .tappable { onClick(section) }
            .testTag("section-row-${section.id}")
            .padding(start = (12 + 16 * depth).dp, end = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(width = 4.dp, height = 16.dp).background(parseHex(section.color), RoundedCornerShape(2.dp)))
        Spacer(Modifier.width(12.dp))
        WText(section.name, 16f, p.text, Modifier.weight(1f))
        // The section's own pages (NotesHome.tsx `SectionLink`).
        WText(index.pages(section).size.toString(), 12.5f, p.textMuted, Modifier.testTag("section-count-${section.id}"))
        Spacer(Modifier.width(8.dp))
        LIcon(Ic.chevronRight, 16.dp, p.textMuted)
    }
    for (child in index.sections(section)) SectionRow(child, index, depth + 1, onClick)
}

@Composable
private fun SectionScreen(index: TreeIndex, section: Section, state: AppState, actions: ShellActions, onNotYet: (String) -> Unit) {
    val p = pal()
    val now = LocalNow.current
    // In the pages panel's sort order, kept on this device (NotesHome.tsx `SectionScreen`: `sortPages(…, pageSort)`).
    val pages = com.notivelo.app.ui.tablet.PagesPanelRules.sorted(index.pages(section), com.notivelo.app.ui.palette.LocalShellUi.current.pageSort)
    val children = index.sections(section)
    Column(Modifier.fillMaxSize().padding(top = 20.dp).padding(horizontal = 16.dp)) {
        BackLink { actions.back() }
        Spacer(Modifier.height(12.dp))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(width = 4.dp, height = 22.dp).background(parseHex(section.color), RoundedCornerShape(2.dp)))
            Spacer(Modifier.width(8.dp))
            WText(section.name, 22f, p.text, Modifier.weight(1f), weight = 700, tracking = -0.02f)
            if (state.canEditNotebook(section.notebookId)) {
                // Select / Done: pick several pages to move together (the bar at the bottom has "Move to…").
                if (pages.isNotEmpty()) {
                    SecondaryButton(if (state.pages.selecting) "Done" else "Select", Ic.listChecks, { actions.pages.togglePageSelect(null) }, Modifier.testTag("page-select"))
                    Spacer(Modifier.width(8.dp))
                }
                SecondaryButton("New page", Ic.plus, { actions.pages.newPage(section.id) }, Modifier.testTag("page-add"))
            }
        }
        Spacer(Modifier.height(18.dp))
        if (pages.isEmpty() && children.isEmpty()) {
            WText("No pages in this section yet.", 15f, p.textMuted, lineHeight = 1.5f)
        } else {
            Column(Modifier.fillMaxWidth().hairline(p.border, top = true).verticalScroll(rememberScrollState())) {
                for (child in children) SectionRow(child, index, 0) { actions.openSection(it.id) }
                for (page in pages) PageListRow(page, state.taskCounts[page.id] ?: 0, relativeTime(page.updatedAt, now)) { if (state.pages.selecting) actions.pages.pickPage(page.id) else actions.openPage(page.id) }
                if (pages.isEmpty()) {
                    WText("No pages in this section yet.", 15f, p.textMuted, Modifier.padding(top = 12.dp), lineHeight = 1.5f)
                }
            }
        }
    }
}

@Composable
private fun PageListRow(page: PageMeta, openTasks: Int, edited: String, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(44.dp)
            .hairline(p.border)
            .pickedLook(page.id in com.notivelo.app.ui.pages.LocalPagePicks.current.ids, p.bgActive, p.accent)
            .tappable(onClick)
            .testTag("page-row-${page.id}")
            .padding(start = 12.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) {
            val icon = page.icon
            if (!icon.isNullOrEmpty()) WText(icon, 15f, p.text, lineHeight = 1f) else LIcon(Ic.fileText, 16.dp, p.textMuted)
        }
        Spacer(Modifier.width(12.dp))
        WText(page.title.ifEmpty { "Untitled" }, 16f, p.text, Modifier.weight(1f))
        if (openTasks > 0) {
            LIcon(Ic.circleCheck, 11.dp, p.textMuted)
            WText(" $openTasks", 11f, p.textMuted, lineHeight = 1f)
            Spacer(Modifier.width(10.dp))
        }
        WText(edited, 12.5f, p.textMuted)
    }
}
