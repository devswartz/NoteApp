package com.notivelo.app.ui.pages

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.look.Ic
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.tasks.SelectBarButton
import com.notivelo.app.ui.tasks.SelectDoneButton
import com.notivelo.core.PageMeta

/**
 * Several pages picked to move into another section together (the web's Ctrl-click selection in `treeDnd.ts`, Apple's
 * `PageSelection.swift`). As on the iPad there is a select mode: "Select pages" in a page's menu (or Select on the page list) starts
 * it, a tap then picks a page instead of opening it, and the bar's "Move to…" asks for the section.
 */
@Immutable
data class PagePicks(val selecting: Boolean = false, val ids: List<String> = emptyList())

/** What the page rows read to show and toggle the picked pages. */
val LocalPagePicks = compositionLocalOf { PagePicks() }

/** Pure rules of the page selection (tested in `PageSelectionTest`). */
object PageSelectRules {
    const val MENU_START = "Select pages"
    const val MENU_STOP = "Stop selecting pages"

    /** A tap in select mode: picks the page, or lets it go. */
    fun toggle(ids: List<String>, id: String): List<String> = if (id in ids) ids - id else ids + id

    /** The picked pages that are still in the tree, in the order the lists show them (notebooks, their sections, each section's pages). */
    fun ordered(index: TreeIndex, ids: Collection<String>): List<PageMeta> {
        val wanted = ids.toSet()
        val out = mutableListOf<PageMeta>()
        fun walk(s: com.notivelo.core.Section) {
            out += index.pages(s).filter { it.id in wanted }
            for (c in index.sections(s)) walk(c)
        }
        for (nb in index.notebooks) for (s in index.sections(nb)) walk(s)
        return out
    }

    /** What a move into [sectionId] moves: the picked pages not there already, keeping their order. */
    fun toMove(index: TreeIndex, ids: Collection<String>, sectionId: String): List<PageMeta> = ordered(index, ids).filter { it.sectionId != sectionId }

    /** The section all the picked pages are in (ticked "current" in the picker); none when they come from several. */
    fun commonSection(index: TreeIndex, ids: Collection<String>): String? = ordered(index, ids).map { it.sectionId }.distinct().singleOrNull()

    fun count(n: Int) = "$n selected"

    fun title(n: Int) = if (n == 1) "Move 1 page" else "Move $n pages"

    /** The toast after the move (Apple's "3 pages moved"; one page says what a single move says). */
    fun moved(n: Int) = if (n == 1) "Page moved" else "$n pages moved"
}

/** A picked row: the active fill and a thin accent outline (Apple's Sidebar.swift `picked`). */
fun Modifier.pickedLook(picked: Boolean, fill: Color, accent: Color, radius: Int = 6): Modifier =
    if (picked) background(fill, RoundedCornerShape(radius.dp)).border(1.dp, accent.copy(alpha = 0.6f), RoundedCornerShape(radius.dp)) else this

/**
 * The bar of select mode, over the bottom of the window: how many are picked, "Move to…" and Done. Back, leaving Notes and
 * changing workspace end the mode. Always composed while signed in (so the effect sees the changes).
 */
@Composable
fun PageSelectHost(state: AppState, actions: ShellActions, phone: Boolean, handleBack: Boolean, modifier: Modifier = Modifier) {
    val p = pal()
    val pages = actions.pages
    LaunchedEffect(state.tab, state.workspaceId) {
        if (state.pages.selecting) pages.endPageSelection()
    }
    if (!state.pages.selecting) return
    if (handleBack) BackHandler { pages.endPageSelection() }
    val tree = state.tree ?: return
    val index = remember(tree) { TreeIndex(tree) }
    // Pages deleted or moved away meanwhile no longer count.
    val ids = remember(index, state.pages.selectedPages) { PageSelectRules.ordered(index, state.pages.selectedPages).map { it.id } }
    val shape = RoundedCornerShape(14.dp)
    Row(
        modifier.padding(start = 16.dp, end = 16.dp, bottom = if (phone) 76.dp else 24.dp).testTag("page-select-bar").widthIn(max = 680.dp)
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape).border(1.dp, p.border, shape)
            .padding(horizontal = 8.dp).height(48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        if (ids.isEmpty()) {
            WText(if (phone) "Tap pages to select" else "Click pages to select them", 13.5f, p.textMuted, Modifier.padding(horizontal = 8.dp), weight = 500, lineHeight = 1f)
        } else {
            WText(PageSelectRules.count(ids.size), 13.5f, p.text, Modifier.padding(horizontal = 8.dp), weight = 600, lineHeight = 1f)
            SelectBarButton(Ic.fileSymlink, "Move to…", false) { pages.open(TreeDialog.MovePages(ids)) }
        }
        SelectDoneButton { pages.endPageSelection() }
    }
}

/** "Move 3 pages": the sections the picked pages can go to (the page menu's Move picker, without Copy). */
@Composable
internal fun MovePagesDialog(d: TreeDialog.MovePages, index: TreeIndex, state: PagesState, pages: PagesActions) {
    val p = pal()
    val moving = remember(index, d.ids) { PageSelectRules.ordered(index, d.ids) }
    val targets = remember(index) { TreeRules.targets(index, NodeKind.Page, "") }
    val here = remember(moving) { moving.map { it.sectionId }.distinct().singleOrNull() }
    SettingsDialog(
        title = PageSelectRules.title(moving.size),
        description = null,
        onClose = { pages.close() },
        footer = { SettingsButton("Cancel", { pages.close() }, enabled = !state.busy) },
    ) {
        Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) {
            var lastNotebook: String? = null
            for (t in targets) {
                val sectionId = t.sectionId
                if (sectionId != null) {
                    if (t.notebookId != lastNotebook) {
                        lastNotebook = t.notebookId
                        WText(index.notebook(t.notebookId)?.name.orEmpty(), 12f, p.textMuted, Modifier.padding(start = 8.dp, top = 8.dp, bottom = 2.dp), weight = 600)
                    }
                    val current = sectionId == here
                    MoveTargetRow(t, index, enabled = t.enabled && !state.busy && !current && moving.isNotEmpty(), current = current) { pages.movePages(d.ids, sectionId) }
                }
            }
        }
        if (state.error != null) WText(state.error, 13f, p.danger, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 3)
    }
}
