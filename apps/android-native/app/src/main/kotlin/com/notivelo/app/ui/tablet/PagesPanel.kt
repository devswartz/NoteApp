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
import androidx.compose.ui.res.stringResource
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
import com.notivelo.app.ui.pages.TreeRules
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

    /** The open page's section, else the open section, else the first section of the notebook the sidebar shows. */
    fun section(state: AppState, index: TreeIndex): Section? {
        index.page(state.pageId)?.let { p -> index.section(p.sectionId)?.let { return it } }
        index.section(state.sectionId)?.let { return it }
        val nb = index.resolveNotebook(state.notebookId) ?: return null
        return index.sections(nb).firstOrNull()
    }

    /** [s] or one of its subsections has pages. */
    fun hasPages(index: TreeIndex, s: Section, depth: Int = 0): Boolean =
        index.pages(s).isNotEmpty() || (depth < 10 && index.sections(s).any { hasPages(index, it, depth + 1) })
}

@Composable
fun PagesPanel(state: AppState, index: TreeIndex, actions: ShellActions) {
    val p = pal()
    val ui = LocalShellUi.current
    val section = PagesPanelRules.section(state, index)
    val canEdit = section != null && state.canEditSection(section.id)
    val sort = ui.pageSort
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
                    val newLabel = stringResource(R.string.sidebar_newPage)
                    Box(Modifier.size(24.dp).tappable { actions.pages.newPage(section.id) }.semantics { contentDescription = newLabel }, contentAlignment = Alignment.Center) {
                        LIcon(Ic.filePlus, 15.dp, p.text2)
                    }
                }
            }
        }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 8.dp, end = 8.dp, bottom = 16.dp)) {
            if (section != null) {
                val pages = PagesPanelRules.sorted(index.pages(section), sort)
                val subs = index.sections(section).filter { PagesPanelRules.hasPages(index, it) }
                for (page in pages) PanelPage(state, page, actions)
                for (sub in subs) SubsectionPages(state, index, actions, section.id, sub, 0, sort)
                if (pages.isEmpty() && subs.isEmpty()) {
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
private fun PanelPage(state: AppState, page: PageMeta, actions: ShellActions) {
    // Long press: the page's menu (no dragging in the panel).
    PageRow(page, -1, page.id == state.pageId, state.taskCounts[page.id] ?: 0, TreeMetrics.Tablet, { actions.openPage(page.id) }, {})
}

/** A subsection's pages under a header that folds them (the chevron) or opens the subsection (its name); NotesPanel.tsx `SubsectionPages`. */
@Composable
private fun SubsectionPages(state: AppState, index: TreeIndex, actions: ShellActions, rootId: String, section: Section, depth: Int, sort: String) {
    val p = pal()
    val ui = LocalShellUi.current
    // Folded ones are listed (open by default), shared with the page list's subsection headers.
    val key = "subpages:$rootId:${section.id}"
    val closed = key in ui.collapsedSubPages
    val pages = PagesPanelRules.sorted(index.pages(section), sort)
    Row(
        Modifier.fillMaxWidth().height(32.dp).padding(start = (4 + 12 * depth).dp, top = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(Modifier.size(width = 16.dp, height = 24.dp).tappable { ui.toggleSubPages(key) }, contentAlignment = Alignment.Center) {
            LIcon(if (closed) Ic.chevronRight else Ic.chevronDown, 13.dp, p.textMuted)
        }
        Box(Modifier.size(width = 4.dp, height = 12.dp).background(parseHex(section.color), RoundedCornerShape(2.dp)))
        WText(
            section.name, 12.5f, p.text2,
            Modifier.weight(1f).tappable {
                val target = TreeRules.sectionTarget(index, section, ui.lastPageInSection[section.id])
                if (target != null) actions.openPage(target.id) else actions.openSection(section.id)
            },
            weight = 600,
        )
        if (closed && pages.isNotEmpty()) WText(pages.size.toString(), 11f, p.textMuted, lineHeight = 1f)
    }
    if (!closed) {
        for (page in pages) PanelPage(state, page, actions)
        for (sub in index.sections(section).filter { PagesPanelRules.hasPages(index, it) }) SubsectionPages(state, index, actions, rootId, sub, depth + 1, sort)
    }
}
