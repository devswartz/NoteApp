package com.notivelo.app.ui.pages

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.PageRow
import com.notivelo.app.ui.TreeMetrics
import com.notivelo.app.ui.tappable
import com.notivelo.core.PageMeta

/**
 * The sidebar's FAVOURITES (when there are any, or while a page is dragged) and RECENT (folded by default, up to 5) groups (LOOK.md 4.3), above SECTIONS.
 * [onOpen] opens a page (the phone drawer also closes itself).
 */
@Composable
fun FavouritesAndRecent(
    state: AppState,
    index: TreeIndex,
    actions: ShellActions,
    metrics: TreeMetrics,
    startOpen: Boolean = false,
    drag: TreeDragState? = null,
    onOpen: (PageMeta) -> Unit,
) {
    val favouriteIds = state.workspaceId?.let { state.pages.favourites[it] }.orEmpty()
    val favourites = Favourites.pages(index, favouriteIds)
    var recentOpen by rememberSaveable { mutableStateOf(startOpen) }
    // The Favourites heading is a drop target while a page is dragged in the tree (shown then even with no favourites yet, with a hint).
    val draggingPage = drag?.dragging?.first == NodeKind.Page || drag?.guestPage == true
    // A favourite is dragged before or after another one (viewers too: the order is kept on this device).
    val favouriteDrag = remember { ListDragState() }
    favouriteDrag.onDrop = { id, target, after -> actions.pages.moveFavourite(id, target, after) }
    if (drag != null) {
        drag.onFavourite = { id -> if (id !in favouriteIds) actions.pages.toggleFavourite(id) }
        // A page let go on a favourite row is pinned before that row (notesRows.tsx: toggleFavorite, then moveFavorite).
        drag.favouriteRows = favouriteDrag
        drag.onFavouriteAt = { id, target ->
            if (id !in favouriteIds) actions.pages.toggleFavourite(id)
            actions.pages.moveFavourite(id, target, false)
        }
        DisposableEffect(drag) { onDispose { drag.registerFavourites(null); drag.favouriteRows = null } }
    }
    // The group's bounds: a favourite carried beside the sidebar marks no row and is not moved (ListDrag.kt).
    Column(Modifier.fillMaxWidth().onGloballyPositioned { favouriteDrag.registerArea(it.boundsInRoot()) }) {
        if (favourites.isNotEmpty() || draggingPage) {
            val accent = pal().accent
            // Where a page can be let go to pin it: the heading; with nothing pinned yet, the heading and the hint together.
            val target = if (drag == null) {
                Modifier
            } else {
                Modifier.onGloballyPositioned { drag.registerFavourites(it.boundsInRoot()) }
                    .background(if (drag.overFavourites) accent.copy(alpha = 0.18f) else Color.Transparent, RoundedCornerShape(6.dp))
            }
            val empty = favourites.isEmpty()
            Column(if (empty) Modifier.fillMaxWidth().testTag("favourites-empty").then(target) else Modifier) {
                GroupHeading("FAVOURITES", Ic.star, null, Modifier.testTag("favourites-heading").then(if (empty) Modifier else target)) {}
                if (empty) {
                    WText(
                        stringResource(R.string.sidebar_dropToPin), 12.5f, pal().textMuted,
                        Modifier.padding(start = 26.dp, top = 4.dp, bottom = 4.dp).testTag("favourites-hint"),
                    )
                }
            }
            for (page in favourites) {
                PageRow(page, -1, page.id == state.pageId, state.taskCounts[page.id] ?: 0, metrics, { onOpen(page) }, {}, listDrag = favouriteDrag)
            }
            Spacer(Modifier.height(12.dp))
        }
        GroupHeading("RECENT", Ic.clock, !recentOpen, Modifier.testTag("recent-heading")) { recentOpen = !recentOpen }
        if (recentOpen) {
            val recent = Favourites.recent(index, favouriteIds, state.pageId)
            if (recent.isEmpty()) {
                WText("No pages yet.", 12.5f, pal().textMuted, Modifier.padding(start = 26.dp, top = 4.dp, bottom = 4.dp))
            }
            for (page in recent) {
                PageRow(page, -1, page.id == state.pageId, state.taskCounts[page.id] ?: 0, metrics, { onOpen(page) }, {})
            }
        }
    }
}

/** A group heading: 11.5/600 uppercase muted with its icon; [folded] (null: not foldable) shows the chevron, turned when closed. */
@Composable
private fun GroupHeading(label: String, icon: Int, folded: Boolean?, modifier: Modifier, onToggle: () -> Unit) {
    val p = pal()
    Row(
        modifier.padding(start = 18.dp).height(26.dp).then(if (folded != null) Modifier.tappable(onToggle) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        LIcon(icon, 12.dp, p.textMuted)
        WText(label, 11.5f, p.textMuted, weight = 600, tracking = 0.04f)
        if (folded != null) LIcon(Ic.chevronDown, 12.dp, p.textMuted, Modifier.rotate(if (folded) -90f else 0f))
    }
}
