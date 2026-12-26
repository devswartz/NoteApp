package com.notivelo.app.ui.pages

import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import com.notivelo.app.data.TreeIndex

/** The row a drag is over, and where on it. */
data class DropHit(val kind: NodeKind, val id: String, val zone: DropZone)

/**
 * Drag to reorder in the sections tree: a long press on a page or section row picks it up (a long press that does not move still opens the row's menu),
 * moving shows where it would land (nothing over a row that would refuse it), letting go makes the move ([TreeDrop]) through [onMove]. Rows register their bounds; the pointer is kept in root coordinates.
 */
class TreeDragState(private val slopPx: Float = 12f) {
    private val bounds = mutableStateMapOf<String, Rect>()
    var dragging by mutableStateOf<Pair<NodeKind, String>?>(null)
        private set
    var hit by mutableStateOf<DropHit?>(null)
        private set
    private var pointerX = 0f
    private var pointerY = 0f
    private var startY = 0f
    private var moved = false

    var index: TreeIndex? = null
    var onMove: (TreeMove) -> Unit = {}

    /** The Favourites heading (root bounds): a page let go over it becomes a favourite (NotesPanel.tsx `Group dropTarget`). */
    private var favourites: Rect? = null
    var overFavourites by mutableStateOf(false)
        private set
    var onFavourite: (String) -> Unit = {}

    /** The Favourites rows: a page let go on one is pinned before it, through [onFavouriteAt] (page, the favourite it lands before). */
    var favouriteRows: ListDragState? = null
    var onFavouriteAt: (id: String, target: String) -> Unit = { _, _ -> }

    /** The pages picked in select mode: a drag of one of several carries them all ([PagesDrop]) and lands through [onMovePages]. */
    var picked: List<String> = emptyList()
    var onMovePages: (PagesDrop.Move) -> Unit = {}

    /** Where the "3 pages" badge of such a drag is drawn ([DragBadgeHost]); none: no badge. */
    var badge: DragBadgeState? = null

    /** The row goes with the drag: the one picked up, or another of the picked pages it carries. */
    fun carries(kind: NodeKind, id: String): Boolean {
        val (dk, did) = dragging ?: return false
        if (dk == kind && did == id) return true
        return dk == NodeKind.Page && kind == NodeKind.Page && id in PagesDrop.carried(index, picked, did)
    }

    fun registerFavourites(r: Rect?) { favourites = r }

    private fun key(kind: NodeKind, id: String) = "${kind.name}:$id"

    fun register(kind: NodeKind, id: String, r: Rect) { bounds[key(kind, id)] = r }
    /** A row left the tree. When it is the one being dragged its gesture is gone with it (no end or cancel callback comes): the drag and its highlight must end too. */
    fun forget(kind: NodeKind, id: String) {
        bounds.remove(key(kind, id))
        if (dragging == (kind to id)) cancel()
    }

    fun start(kind: NodeKind, id: String, localY: Float, localX: Float = 0f) {
        val r = bounds[key(kind, id)] ?: return
        dragging = kind to id
        pointerX = r.left + localX
        pointerY = r.top + localY
        startY = pointerY
        moved = false
        update()
    }

    fun move(dy: Float, dx: Float = 0f) {
        if (dragging == null) return
        pointerX += dx
        pointerY += dy
        if (kotlin.math.abs(pointerY - startY) > slopPx) moved = true
        update()
    }

    private fun update() {
        val (dk, did) = dragging ?: return
        val fav = favourites
        // Several pages carried: the badge follows the pointer once the drag has moved.
        val carried = if (dk == NodeKind.Page && moved) PagesDrop.carried(index, picked, did).size else 0
        if (carried > 1) badge?.show(carried, Offset(pointerX, pointerY)) else badge?.hide()
        // Beside the tree (a tablet: over the pages panel or the page): nothing is a drop target there, so no row stays
        // marked and letting go moves nothing (the web clears the highlight when the pointer leaves the pane).
        if (outsideTree()) {
            overFavourites = false
            hit = null
            favouriteRows?.guestHover(null)
            return
        }
        overFavourites = dk == NodeKind.Page && fav != null && pointerY >= fav.top && pointerY < fav.bottom
        if (overFavourites) {
            hit = null
            favouriteRows?.guestHover(null)
            return
        }
        // Over a favourite row: the page is pinned before it.
        if (dk == NodeKind.Page && favouriteRows?.guestHover(Offset(pointerX, pointerY), PagesDrop.carried(index, picked, did)) != null) {
            hit = null
            return
        }
        // Several picked pages are dragged together: none of them is a place to drop (treeDnd.ts `drag.ids?.includes(id)`).
        val group = if (dk == NodeKind.Page) PagesDrop.carried(index, picked, did).map { key(NodeKind.Page, it) } else emptyList()
        val over = bounds.entries.firstOrNull { pointerY >= it.value.top && pointerY < it.value.bottom && it.key != key(dk, did) && it.key !in group }
        hit = over?.let {
            val kind = NodeKind.valueOf(it.key.substringBefore(':'))
            val id = it.key.substringAfter(':')
            val zone = TreeDrop.zone(kind, pointerY, it.value.top, it.value.bottom)
            val idx = index ?: return@let DropHit(kind, id, zone)
            // A row that would refuse the drop gets no mark (the web shows none either): it must not look accepted until let go.
            val upperHalf = pointerY < (it.value.top + it.value.bottom) / 2f
            TreeDrop.accepted(idx, dk, did, kind, id, zone, upperHalf)?.let { z -> DropHit(kind, id, z) }
        }
    }

    /** The pointer is left or right of every row of the tree (and of the Favourites heading). */
    private fun outsideTree(): Boolean {
        val rows = bounds.values + listOfNotNull(favourites)
        if (rows.isEmpty()) return false
        return pointerX < rows.minOf { it.left } || pointerX >= rows.maxOf { it.right }
    }

    /** Let go: the move the drop makes (done through [onMove]), or [onTap] when the finger never moved (the row's menu). */
    fun end(onTap: () -> Unit) {
        val (dk, did) = dragging ?: return
        val h = hit
        val idx = index
        val wasMoved = moved
        val toFavourites = overFavourites && dk == NodeKind.Page
        val favourite = favouriteRows?.guest?.takeIf { dk == NodeKind.Page }
        val carried = if (dk == NodeKind.Page) PagesDrop.carried(idx, picked, did) else emptyList()
        cancel()
        if (!wasMoved) { onTap(); return }
        if (toFavourites) { onFavourite(did); return }
        if (favourite != null) { carried.forEach { onFavouriteAt(it, favourite) }; return }
        if (h == null || idx == null) return
        val several = if (dk == NodeKind.Page) PagesDrop.carried(idx, picked, did) else emptyList()
        if (several.size > 1) { PagesDrop.resolve(idx, several, h.kind, h.id, h.zone)?.let(onMovePages); return }
        TreeDrop.resolve(idx, dk, did, h.kind, h.id, h.zone)?.let(onMove)
    }

    fun cancel() { dragging = null; hit = null; moved = false; overFavourites = false; badge?.hide(); favouriteRows?.guestHover(null) }

    /** A page is being dragged out of the tablet's pages panel ([ListDragState]): the Favourites heading shows for it as for a page dragged in the tree. */
    var guestPage by mutableStateOf(false)
        private set

    fun guest(on: Boolean) {
        guestPage = on
        if (!on) hoverPage(null)
    }

    /**
     * That page is held at [at] (root), with the pages it [carried] along: the section row, the Favourites heading or the favourite
     * row under it is lit. Null, or left of every row: nothing is.
     */
    fun hoverPage(at: Offset?, carried: List<String> = emptyList()) {
        if (dragging != null) return
        val rows = bounds.values + listOfNotNull(favourites)
        if (at == null || rows.isEmpty() || at.x < rows.minOf { it.left }) {
            overFavourites = false
            hit = null
            favouriteRows?.guestHover(null)
            return
        }
        val fav = favourites
        overFavourites = fav != null && at.y >= fav.top && at.y < fav.bottom
        if (favouriteRows?.guestHover(if (overFavourites) null else at, carried) != null) {
            hit = null
            return
        }
        val prefix = NodeKind.Section.name + ":"
        val over = if (overFavourites) null else bounds.entries.firstOrNull { it.key.startsWith(prefix) && at.y >= it.value.top && at.y < it.value.bottom }
        hit = over?.let { DropHit(NodeKind.Section, it.key.substringAfter(':'), DropZone.Into) }
    }

    /**
     * That page let go here, with the pages it [carried] along (several picked ones): pinned over the Favourites heading or a
     * favourite row, else moved to the end of the lit section ([onMove], [onMovePages]).
     */
    fun dropPage(id: String, carried: List<String> = listOf(id)) {
        // The tree's own drag keeps its mark; the page from the panel is let go all the same.
        if (dragging != null) {
            guestPage = false
            return
        }
        val h = hit
        val idx = index
        val toFavourites = overFavourites
        val favourite = favouriteRows?.guest
        guest(false)
        if (toFavourites) { carried.forEach(onFavourite); return }
        if (favourite != null) { carried.forEach { onFavouriteAt(it, favourite) }; return }
        if (h == null || idx == null) return
        if (carried.size > 1) { PagesDrop.resolve(idx, carried, h.kind, h.id, h.zone)?.let(onMovePages); return }
        TreeDrop.resolve(idx, NodeKind.Page, id, h.kind, h.id, h.zone)?.let(onMove)
    }
}

/** Makes a row a drag source and a drop target; [onMenu] runs when it is long-pressed without moving. */
@Composable
fun Modifier.treeDrag(drag: TreeDragState?, kind: NodeKind, id: String, onMenu: () -> Unit): Modifier {
    if (drag == null) return this
    DisposableEffect(kind, id) { onDispose { drag.forget(kind, id) } }
    return this
        .onGloballyPositioned { drag.register(kind, id, it.boundsInRoot()) }
        .pointerInput(kind, id) {
            detectDragGesturesAfterLongPress(
                onDragStart = { o: Offset -> drag.start(kind, id, o.y, o.x) },
                onDrag = { change, amount -> change.consume(); drag.move(amount.y, amount.x) },
                onDragEnd = { drag.end(onMenu) },
                onDragCancel = { drag.cancel() },
            )
        }
        .alpha(if (drag.carries(kind, id)) 0.45f else 1f)
}

/** The drop indicator on a row: a line above or below it, or a tinted row when a drop lands inside. */
fun Modifier.dropMark(drag: TreeDragState?, kind: NodeKind, id: String, color: Color): Modifier {
    val h = drag?.hit?.takeIf { it.kind == kind && it.id == id } ?: return this
    return drawBehind {
        when (h.zone) {
            DropZone.Before -> drawRect(color, topLeft = Offset(0f, 0f), size = androidx.compose.ui.geometry.Size(size.width, 3f))
            DropZone.After -> drawRect(color, topLeft = Offset(0f, size.height - 3f), size = androidx.compose.ui.geometry.Size(size.width, 3f))
            DropZone.Into -> drawRect(color.copy(alpha = 0.18f))
        }
    }
}
