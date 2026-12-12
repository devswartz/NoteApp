package com.notivelo.app.edit

import kotlin.math.roundToInt

/**
 * Resizing a picture by its corner (the web's image node view, Apple's image handle): the width follows the finger (either bottom corner), from 80 dp (the web's and the engine's minimum) to
 * the room in the box, and the height keeps the picture's aspect; the end of the drag writes `setImageWidth {pos, width, height}`
 * (one undo step). Pure, for the tests.
 */
object ImageResize {
    const val MIN = 80f

    /** A drag in progress: the line, the node's position, the start width, the room, where the finger went down (px), the width now, the picture's natural size,
     *  and whether it is the bottom-left handle (dragging left grows the picture; it stays left-aligned, as on the web). */
    class Drag(val line: Int, val pos: Int, val startDp: Float, val availDp: Float, val downX: Float, val widthDp: Float, val naturalW: Int, val naturalH: Int, val left: Boolean = false)

    /** The width for a drag of [dxDp] from [startDp], kept within 80 dp and the room, in whole dp. */
    fun width(startDp: Float, dxDp: Float, availDp: Float): Float =
        (startDp + dxDp).coerceIn(MIN, maxOf(MIN, availDp)).roundToInt().toFloat()

    /** Width and height (dp) of a picture shown [widthDp] wide. */
    fun size(widthDp: Float, naturalW: Int, naturalH: Int): Pair<Float, Float> =
        widthDp to if (naturalW > 0) (widthDp * naturalH / naturalW).roundToInt().toFloat() else (widthDp * 0.6f).roundToInt().toFloat()

    /** The engine call at the end of the drag. */
    fun command(pos: Int, widthDp: Float, naturalW: Int, naturalH: Int): Pair<String, String> {
        val h = size(widthDp, naturalW, naturalH).second
        return "setImageWidth" to "{\"pos\":$pos,\"width\":${widthDp.roundToInt()},\"height\":${h.roundToInt()}}"
    }
}
