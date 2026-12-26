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
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned

/**
 * Drag to reorder in a flat list of page rows outside the sections tree: the sidebar's Favourites (notesRows.tsx `favorite`) and the
 * tablet's pages panel (NotesPanel.tsx `PagesPanel`). A long press picks a row up (one that does not move still opens the row's menu),
 * letting go on the top or bottom half of another row puts it before or after that one ([onDrop]).
 * The pages panel also gives its list's bounds ([registerArea]) and the sidebar's drag ([tree]): a page let go below the last row goes
 * to the end ([onDropEnd]); one carried left of the list, over the sidebar, lights the section or the Favourites heading under it and
 * is let go there ([TreeDragState.dropPage]). Right of the list (over the page) nothing takes it.
 */
class ListDragState(private val slopPx: Float = 12f) {
    private val rows = mutableStateMapOf<String, Rect>()
    var dragging by mutableStateOf<String?>(null)
        private set
    var hit by mutableStateOf<DropHit?>(null)
        private set
    private var pointer = Offset.Zero
    private var origin = Offset.Zero
    private var moved = false
    private var area: Rect? = null

    var tree: TreeDragState? = null
    var onDrop: (id: String, target: String, after: Boolean) -> Unit = { _, _, _ -> }
    var onDropEnd: (id: String) -> Unit = {}

    /** The rows a drag of a row carries: several picked pages go together ([PagesDrop.carried]); just the row by default. */
    var carried: (String) -> List<String> = { listOf(it) }
    /** Where the "3 pages" badge of such a drag is drawn ([DragBadgeHost]); none: no badge. */
    var badge: DragBadgeState? = null

    /** The row goes with the drag: the one picked up, or another row it carries. */
    fun carries(id: String): Boolean = dragging?.let { it == id || id in carried(it) } ?: false

    /**
     * The row a page from elsewhere is held over (dragged in the sections tree or out of the pages panel): the Favourites rows take
     * such a page, pinned before the row (notesRows.tsx: a favourite row takes a page "inside").
     */
    var guest by mutableStateOf<String?>(null)
        private set

    /** That page is held at [at] (root; null: gone). Lights the row under it, unless it is one of the pages carried ([except]), and gives its id. */
    fun guestHover(at: Offset?, except: Collection<String> = emptyList()): String? {
        val over = if (at == null || dragging != null) null else rows.entries.firstOrNull { it.value.contains(at) && it.key !in except }?.key
        guest = over
        return over
    }

    fun registerArea(r: Rect?) { area = r }

    fun register(id: String, r: Rect) { rows[id] = r }

    /** A row left the list. When it is the one being dragged its gesture is gone with it: the drag ends too. */
    fun forget(id: String) {
        rows.remove(id)
        if (dragging == id) cancel()
    }

    fun start(id: String, local: Offset) {
        val r = rows[id] ?: return
        dragging = id
        pointer = Offset(r.left + local.x, r.top + local.y)
        origin = pointer
        moved = false
        tree?.guest(true)
        update()
    }

    fun move(by: Offset) {
        if (dragging == null) return
        pointer += by
        if (kotlin.math.abs(pointer.x - origin.x) > slopPx || kotlin.math.abs(pointer.y - origin.y) > slopPx) moved = true
        update()
    }

    /** Left of the list: over the sidebar. */
    private fun overTree(): Boolean = area?.let { pointer.x < it.left } ?: false

    private fun update() {
        val id = dragging ?: return
        val group = carried(id)
        if (moved && group.size > 1) badge?.show(group.size, pointer) else badge?.hide()
        if (overTree()) {
            hit = null
            tree?.hoverPage(pointer, group)
            return
        }
        tree?.hoverPage(null)
        val a = area
        if (a != null && pointer.x >= a.right) {
            hit = null
            return
        }
        val y = pointer.y
        val over = rows.entries.firstOrNull { y >= it.value.top && y < it.value.bottom && it.key != id && it.key !in group }
        hit = over?.let { DropHit(NodeKind.Page, it.key, TreeDrop.zone(NodeKind.Page, y, it.value.top, it.value.bottom)) }
    }

    /** Let go: the drop it makes, or [onTap] when the finger never moved (the row's menu). */
    fun end(onTap: () -> Unit) {
        val id = dragging ?: return
        val h = hit
        val wasMoved = moved
        val toTree = overTree()
        val a = area
        val at = pointer
        val below = a != null && a.contains(at) && rows.values.all { at.y >= it.bottom }
        val t = tree
        val group = carried(id)
        dragging = null
        hit = null
        moved = false
        badge?.hide()
        if (!wasMoved || !toTree) t?.guest(false)
        if (!wasMoved) { onTap(); return }
        if (toTree) { t?.dropPage(id, group); return }
        if (h != null) onDrop(id, h.id, h.zone == DropZone.After) else if (below) onDropEnd(id)
    }

    fun cancel() {
        dragging = null
        hit = null
        moved = false
        badge?.hide()
        tree?.guest(false)
    }
}

/** Makes a row of a flat list a drag source and a drop target, with the line that shows where a drop lands; [onMenu] runs when it is long-pressed without moving. */
@Composable
fun Modifier.listDrag(drag: ListDragState?, id: String, color: Color, onMenu: () -> Unit): Modifier {
    if (drag == null) return this
    DisposableEffect(drag, id) { onDispose { drag.forget(id) } }
    return this
        .onGloballyPositioned { drag.register(id, it.boundsInRoot()) }
        .pointerInput(drag, id) {
            detectDragGesturesAfterLongPress(
                onDragStart = { o: Offset -> drag.start(id, o) },
                onDrag = { change, amount -> change.consume(); drag.move(amount) },
                onDragEnd = { drag.end(onMenu) },
                onDragCancel = { drag.cancel() },
            )
        }
        .alpha(if (drag.carries(id)) 0.45f else 1f)
        .drawBehind {
            if (drag.guest == id) drawRect(color.copy(alpha = 0.18f))
            val h = drag.hit?.takeIf { it.id == id } ?: return@drawBehind
            val top = if (h.zone == DropZone.After) size.height - 3f else 0f
            drawRect(color, topLeft = Offset(0f, top), size = Size(size.width, 3f))
        }
}
