package com.notivelo.app.ui.page

import kotlin.math.hypot
import kotlin.math.max

/** A box's rectangle on the page (page dp, as the core stores boxes; [h] as drawn), its z-order and whether it is the wide one. */
data class BoxRect(val id: String, val x: Double, val y: Double, val w: Double, val h: Double, val z: Double, val wide: Boolean = false) {
    fun holds(px: Double, py: Double): Boolean = px >= x && px <= x + w && py >= y && py <= y + h

    /** How far (px, py) is from this rectangle: 0 inside. */
    fun distance(px: Double, py: Double): Double {
        val dx = max(0.0, max(x - px, px - (x + w)))
        val dy = max(0.0, max(y - py, py - (y + h)))
        return hypot(dx, dy)
    }
}

/**
 * Picture boxes (docs/design/images.md, "Phase B, as built"): a box that is not wide and holds one picture (and otherwise only
 * empty lines) is a free picture on the page. The core tells which boxes are picture boxes (`pictureBoxIds`) and moves pictures
 * (`moveImage`, one undo step); the maths of where they go is here. Pure, so it is unit-tested.
 */
object PictureBox {
    /** A press must move this far (dp) before it drags the picture; less is a tap or a long press. */
    const val DRAG_SLOP = 4f

    /** A picture box is as wide as its picture: the picture's own width, else its natural width, else the stored box width. */
    fun widthDp(attrWidth: Double?, naturalWidth: Double?, stored: Double): Double = when {
        attrWidth != null && attrWidth > 0 -> attrWidth
        naturalWidth != null && naturalWidth > 0 -> naturalWidth
        else -> stored
    }

    /** Has a press moved far enough to drag ([dx], [dy] and [slop] in one unit)? */
    fun dragging(dx: Float, dy: Float, slop: Float): Boolean = hypot(dx, dy) > slop

    /**
     * "Put back in text": the box a picture at ([px], [py]) (its top-left) goes into. The topmost other box whose rectangle holds
     * that point, else the page's wide box, else the nearest box; null when there is no other box.
     */
    fun putBackTarget(boxes: List<BoxRect>, self: String, px: Double, py: Double): String? {
        val others = boxes.filter { it.id != self }
        if (others.isEmpty()) return null
        others.filter { it.holds(px, py) }.maxByOrNull { it.z }?.let { return it.id }
        others.firstOrNull { it.wide }?.let { return it.id }
        return others.minByOrNull { it.distance(px, py) }?.id
    }

    /**
     * Where in the target's text a put-back picture goes: before the first top-level block whose top is below the picture's top,
     * else at the end. [blockTops]: each top-level block's index and top (one unit with [pictureTop]), in order; [count]: how
     * many top-level blocks the box has.
     */
    fun putBackIndex(blockTops: List<Pair<Int, Double>>, pictureTop: Double, count: Int): Int =
        blockTops.firstOrNull { it.second > pictureTop }?.first ?: count

    /**
     * The first line of each top-level block from a box's lines in order ([lines]: the line's block index, null when unknown, and
     * its top): a block's top is the top of its first line.
     */
    fun blockTops(lines: List<Pair<Int?, Double>>): List<Pair<Int, Double>> {
        val seen = HashSet<Int>()
        val out = ArrayList<Pair<Int, Double>>()
        for ((i, top) in lines) if (i != null && seen.add(i)) out.add(i to top)
        return out
    }

    /**
     * The box a dragged picture is dropped into, from the box under the finger ([hit]): not its own box ([self]) and not another
     * picture box ([pictures]); null means the drop is on empty canvas.
     */
    fun dropTarget(hit: String?, self: String, pictures: Set<String>): String? =
        hit?.takeIf { it != self && it !in pictures }

    /**
     * Where an edited picture box is drawn (page dp): the text view's inset ([padX], [padY]) goes outside the picture, so the
     * picture stays where it was drawn while the box was not edited.
     */
    fun editedPlace(x: Float, y: Float, pictureW: Float, padX: Float, padY: Float): Triple<Float, Float, Float> =
        Triple(x - padX, y - padY, pictureW + 2 * padX)
}
