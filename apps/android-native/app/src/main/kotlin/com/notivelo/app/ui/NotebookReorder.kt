package com.notivelo.app.ui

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
 * Drag to reorder notebooks in the notebook dropdown (the web's `moveNotebook` in `treeDnd.ts`; Windows' `DropNotebook`): a notebook goes
 * before or after another of the open workspace. Pure, for the JVM tests.
 */
object NotebookReorder {
    /** A notebook row has two halves: the top one drops before it, the bottom one after it. */
    fun after(y: Float, top: Float, bottom: Float): Boolean = y - top >= (bottom - top) / 2f

    /**
     * The place the drop gives [dragId] among the other notebooks of [order] (0 first), or null when nothing would change (onto itself,
     * back where it was, a notebook that is not in the list).
     */
    fun index(order: List<String>, dragId: String, targetId: String, after: Boolean): Int? {
        if (dragId == targetId || dragId !in order) return null
        val others = order.filter { it != dragId }
        val at = others.indexOf(targetId)
        if (at < 0) return null
        val to = if (after) at + 1 else at
        return if (others.toMutableList().apply { add(to, dragId) } == order) null else to
    }
}

/** The notebook row a drag is over, and which half of it. */
data class NotebookDropHit(val id: String, val after: Boolean)

/**
 * The drag itself: a long press on a notebook row picks it up, moving shows a line where it would land, letting go asks for the move
 * through [onPlace] ([NotebookReorder.index]). Rows register their bounds; the pointer is kept in root coordinates (as `TreeDragState`).
 */
class NotebookDragState(private val slopPx: Float = 12f) {
    private val bounds = mutableStateMapOf<String, Rect>()
    var dragging by mutableStateOf<String?>(null)
        private set
    var hit by mutableStateOf<NotebookDropHit?>(null)
        private set
    private var pointerX = 0f
    private var pointerY = 0f
    private var startY = 0f
    private var moved = false

    /** The notebooks that can be reordered, top to bottom. */
    var order: List<String> = emptyList()
    var onPlace: (id: String, index: Int) -> Unit = { _, _ -> }

    fun register(id: String, r: Rect) { bounds[id] = r }

    /** A row left the menu. When it is the one being dragged its gesture is gone with it: the drag and its line must end too. */
    fun forget(id: String) {
        bounds.remove(id)
        if (dragging == id) cancel()
    }

    fun start(id: String, localY: Float, localX: Float = 0f) {
        val r = bounds[id] ?: return
        dragging = id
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
        val id = dragging ?: return
        // Beside the dropdown: no row is a drop target there, so no line stays and letting go moves nothing (as `TreeDragState`).
        if (outsideRows()) {
            hit = null
            return
        }
        val over = bounds.entries.firstOrNull { it.key != id && pointerY >= it.value.top && pointerY < it.value.bottom }
        hit = over?.let { NotebookDropHit(it.key, NotebookReorder.after(pointerY, it.value.top, it.value.bottom)) }
    }

    /** The pointer is left or right of every row of the dropdown. */
    private fun outsideRows(): Boolean {
        val rows = bounds.values
        if (rows.isEmpty()) return false
        return pointerX < rows.minOf { it.left } || pointerX >= rows.maxOf { it.right }
    }

    /** Let go: the move the drop makes, if any. A press that never moved does nothing. */
    fun end() {
        val id = dragging ?: return
        val h = hit
        val wasMoved = moved
        cancel()
        if (!wasMoved || h == null) return
        NotebookReorder.index(order, id, h.id, h.after)?.let { onPlace(id, it) }
    }

    fun cancel() { dragging = null; hit = null; moved = false }
}

/** Makes a notebook row of the dropdown a drag source and a drop target, with the line above or below it where a drop would land. */
@Composable
fun Modifier.notebookDrag(drag: NotebookDragState?, id: String, color: Color): Modifier {
    if (drag == null) return this
    DisposableEffect(id) { onDispose { drag.forget(id) } }
    val mark = drag.hit?.takeIf { it.id == id }
    return this
        .onGloballyPositioned { drag.register(id, it.boundsInRoot()) }
        .pointerInput(id) {
            detectDragGesturesAfterLongPress(
                onDragStart = { o: Offset -> drag.start(id, o.y, o.x) },
                onDrag = { change, amount -> change.consume(); drag.move(amount.y, amount.x) },
                onDragEnd = { drag.end() },
                onDragCancel = { drag.cancel() },
            )
        }
        .alpha(if (drag.dragging == id) 0.45f else 1f)
        .drawBehind {
            if (mark != null) drawRect(color, topLeft = Offset(0f, if (mark.after) size.height - 3f else 0f), size = Size(size.width, 3f))
        }
}
