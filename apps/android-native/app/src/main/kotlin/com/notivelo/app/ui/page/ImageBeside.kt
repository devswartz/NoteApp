package com.notivelo.app.ui.page

import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.layout.LayoutCoordinates
import com.notivelo.core.ContentNode

/**
 * The space beside a picture starts a new box there (docs/design/images.md, phase A; the web's `src/editor/imageBeside.ts`).
 *
 * A picture is a block in a box's text, so the blank space to its right still belongs to the box (the page's main box spans the
 * whole page width): a tap there only ever put the caret after the picture. On the tablet canvas (boxes at their places; phones
 * stack them and are unchanged) a tap level with a top-level picture, more than [GAP] dp past its right edge and still inside
 * the box, makes a new box at that spot instead, its first line level with the picture's top, through the same call as a tap on
 * empty canvas (so an empty box still goes away when it is left). A tap closer to the picture keeps the caret after it.
 * Both the box being edited (BoxTextView) and a drawn box (PageScreen's BoxView, through [PictureSpots]) ask here. Pure, for the tests.
 */
object ImageBeside {
    /** Page dp right of a picture that still put the caret after it; past this a tap starts a box (docs/design/images.md, the web's BESIDE_IMAGE_GAP). */
    const val GAP = 48f

    /** Is (x, y) in the blank band beside a picture: level with it (top to bottom), more than [gap] past its right edge, not past the box's right edge. One unit throughout. */
    fun inBand(pictureTop: Float, pictureBottom: Float, pictureRight: Float, boxRight: Float, x: Float, y: Float, gap: Float): Boolean =
        y >= pictureTop && y <= pictureBottom && x > pictureRight + gap && x <= boxRight

    /**
     * Where the new box goes (page dp): at the tap's x, and high enough that its first line is level with the picture's top (the
     * box's text starts [inset] below its top). [boxX], [boxY]: the tapped box (page dp); [tapX], [pictureTop]: dp from its top-left.
     */
    fun newBoxAt(boxX: Double, boxY: Double, tapX: Float, pictureTop: Float, inset: Float = PageLayout.BOX_PAD_Y): Pair<Double, Double> =
        BoxGeom.clampPos(boxX + tapX, boxY + pictureTop - inset)
}

/**
 * The tablet canvas's answer to a tap beside a picture ([ImageBeside]): make the new box. Arguments in px from the box's top-left:
 * the tap's x, the picture's top. Null where nothing is made (phones, a page that cannot be typed on, the pen out).
 */
internal val LocalBesideImage = compositionLocalOf<((Float, Float) -> Unit)?> { null }

/** A drawn picture (Blocks.kt ImageBlock): its block and where it is drawn. */
internal class PictureSpot {
    var node: ContentNode? = null
    var coords: LayoutCoordinates? = null
}

/** A drawn box's pictures, so a tap on the box can tell whether it is beside one of its top-level pictures. */
internal class PictureSpots {
    /** The box's top-level blocks as drawn: a picture counts only if it is one of these (not in a list, quote, table…). */
    var top: List<ContentNode> = emptyList()

    /** The box as drawn (the coordinates its taps come in). */
    var coords: LayoutCoordinates? = null
    val spots = ArrayList<PictureSpot>()

    /** The top (px from the box's top) of the top-level picture whose blank band (x, y) is in, or null. [gap] in px. */
    fun besideAt(x: Float, y: Float, gap: Float): Float? {
        val box = coords?.takeIf { it.isAttached } ?: return null
        for (s in spots) {
            val n = s.node ?: continue
            if (top.none { it === n }) continue
            val c = s.coords?.takeIf { it.isAttached } ?: continue
            val r = box.localBoundingBoxOf(c, false)
            if (ImageBeside.inBand(r.top, r.bottom, r.right, box.size.width.toFloat(), x, y, gap)) return r.top
        }
        return null
    }
}

internal val LocalPictureSpots = staticCompositionLocalOf<PictureSpots?> { null }
