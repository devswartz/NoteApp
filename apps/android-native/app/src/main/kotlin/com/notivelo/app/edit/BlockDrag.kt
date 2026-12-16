package com.notivelo.app.edit

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect

/** Where the block grip sits in the edited box: the block's view offset, its first row's top and height (view px). */
data class GripSpec(val from: Int, val top: Float, val rowHeight: Float)

/** Where a dragged block lands: before or after the block holding [offset]; [lineY] is the drop line (content px). */
data class DropSpot(val offset: Int, val after: Boolean, val lineY: Float)

/**
 * The block grip (the web's drag handle, LOOK 4.5.5): a block, or the picked lines, dragged within the edited box
 * (`moveBlock`, `pickMoveTo`) or into another box (`takeBlock` / `takePicks` there, `insertBlockAt` here, one page undo
 * step through `linkUndoSteps`; see ShellActions.moveBlockToBox).
 */
object BlockDrag {
    /** Each box of the open page in window px (registered by the page as boxes are placed). */
    val boxes = HashMap<String, Rect>()

    /** The box under [p]: the edited one when it is there, else the smallest box holding the point. */
    fun hit(boxes: Map<String, Rect>, p: Offset, edited: String): String? {
        if (boxes[edited]?.contains(p) == true) return edited
        return boxes.entries.filter { it.value.contains(p) }.minByOrNull { it.value.width * it.value.height }?.key
    }

    /** After the block when [y] is below its middle. */
    fun after(top: Float, bottom: Float, y: Float): Boolean = y > (top + bottom) / 2f

    /** The line at [y] from (top, height, start offset) rows in order; below the last row, the last one. */
    fun lineAt(rows: List<Triple<Float, Float, Int>>, y: Float): Int? {
        if (rows.isEmpty()) return null
        return (rows.firstOrNull { y < it.first + it.second } ?: rows.last()).third
    }

    /** A drop at [y] (content px) in a box laid out as [g] over engine [e]: the block there and the side, by the block's middle. */
    fun dropSpot(g: BoxGeometry, e: TextEngine, y: Float): DropSpot? {
        val o = lineAt(g.lines.map { Triple(it.top, it.height, it.start) }, y) ?: return null
        val ext = e.blockExtent(o) ?: (o until o)
        val first = g.lineAt(ext.first) ?: return null
        val last = g.lineAt(maxOf(ext.first, ext.last + 1)) ?: first
        val top = first.top
        val bottom = last.top + last.height
        val after = after(top, bottom, y)
        return DropSpot(ext.first, after, if (after) bottom else top)
    }
}
