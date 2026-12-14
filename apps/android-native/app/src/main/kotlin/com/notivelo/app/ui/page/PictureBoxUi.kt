package com.notivelo.app.ui.page

import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.ShellActions
import com.notivelo.app.edit.BlockDrag
import com.notivelo.app.edit.BoxLayoutBuilder
import com.notivelo.app.edit.BoxTextView
import com.notivelo.app.edit.EditContext
import com.notivelo.app.edit.LocalEditContext
import com.notivelo.app.edit.LocalPageActions
import com.notivelo.app.edit.PictureDrop
import com.notivelo.app.edit.TextEngine
import com.notivelo.core.ContentNode
import com.notivelo.core.ImageTarget
import com.notivelo.core.NodeKind
import kotlin.math.roundToInt

/**
 * What a box on the tablet canvas needs for its pictures to float (images phase B, docs/design/images.md): the box's stored place
 * (page dp, as the core stores it), the page's ruled state (a moved picture box snaps as a moved box does), and where a picture
 * box's move shows ([onPreview]) and is written ([onCommit]). Phones have none: their boxes stack, nothing is placed by position.
 */
class PictureHooks(
    val x: Double,
    val y: Double,
    val w: Double,
    val ruled: Boolean,
    val onPreview: (BoxDrag?) -> Unit,
    val onCommit: (BoxDrag) -> Unit,
)

/** The edited box's picture wiring: which box, whether it is a picture box, and the canvas hooks (null on phones). */
class PictureEdit(val boxId: String, val pictureBox: Boolean, val canvas: PictureHooks?)

/** Provided around the edited box (PageScreen's BoxView); the editor (BoxEditor) hands it to its text view through [wirePictures]. */
internal val LocalPictureEdit = staticCompositionLocalOf<PictureEdit?> { null }

/** A drawn picture box's layout coordinates (live), for the drag's window positions. */
private class CoordsHolder {
    var coords: LayoutCoordinates? = null
}

/** The picture block of a picture box's top-level blocks and its index, if any. */
internal fun pictureNode(nodes: List<ContentNode>): Pair<Int, ContentNode>? {
    val i = nodes.indexOfFirst { it.kind == NodeKind.Image }
    return if (i < 0) null else i to nodes[i]
}

/**
 * The drop's block index in a box's text ([bounds]: the box in window px, the edited box's frame included when [framed]), for a
 * drop at window y [wy]: the box laid out as the edited box would lay it out, the drop line by the block's middle (BlockDrag).
 */
internal fun dropLocate(bounds: Rect, wy: Float, env: PageEnv, d: Float, framed: Boolean): (TextEngine) -> Int? = { e ->
    val padX = PageLayout.BOX_PAD_X * d
    val padY = PageLayout.BOX_PAD_Y * d
    val top = bounds.top + if (framed) BoxGeom.FRAME_TOP * d else 0f
    val w = bounds.width - if (framed) BoxGeom.FRAME_END * d else 0f
    val g = BoxLayoutBuilder.build(e.render(), env, d, maxOf(1, (w - 2 * padX).roundToInt()))
    BlockDrag.dropSpot(g, e, wy - top - padY)?.let { e.blockIndexAt(it.offset, it.after) }
}

/**
 * A picture of box [fromBox] (top-level block [index]) let go at window ([wx], [wy]): into the text of the box under the finger
 * (not its own, not another picture box) at the drop line, else [onCanvas] (a new picture box, or the picture box moved).
 */
internal fun dropPicture(actions: ShellActions, env: PageEnv, ec: EditContext, fromBox: String, index: Int, wx: Float, wy: Float, d: Float, onCanvas: () -> Unit) {
    val others = BlockDrag.boxes.filterKeys { it != fromBox }
    val edited = ec.editing?.boxId ?: ""
    val target = PictureBox.dropTarget(BlockDrag.hit(others, Offset(wx, wy), edited), fromBox, ec.pictures)
    val bounds = target?.let { BlockDrag.boxes[it] }
    if (target == null || bounds == null) {
        onCanvas()
        return
    }
    actions.moveImageToBox(fromBox, index, target, dropLocate(bounds, wy, env, d, target == edited))
}

/**
 * "Put back in text" (docs/design/images.md): the picture box's picture goes into the topmost other box holding its top-left (else
 * the wide box, else the nearest), before the first top-level block whose top is below the picture's top (else at the end).
 * Boxes' heights are as drawn where known; on phones the stored places are only an approximation of the stacked page.
 */
internal fun putPictureBack(actions: ShellActions, env: PageEnv, ec: EditContext, boxId: String, index: Int, d: Float) {
    val me = ec.boxes.firstOrNull { it.id == boxId } ?: return
    val rects = ec.boxes.map { b ->
        val h = BlockDrag.boxes[b.id]?.height?.let { (it / d).toDouble() } ?: BoxGeom.UNMEASURED_H
        BoxRect(b.id, b.x, b.y, b.w, h, b.z, b.wide)
    }
    val targetId = PictureBox.putBackTarget(rects, boxId, me.x, me.y) ?: return
    val t = ec.boxes.firstOrNull { it.id == targetId } ?: return
    // A wide box is drawn as wide as the page: its drawn width where known.
    val widthDp = BlockDrag.boxes[targetId]?.width?.let { (it / d).toDouble() } ?: t.w
    actions.moveImageToBox(boxId, index, targetId) { e ->
        val g = BoxLayoutBuilder.build(e.render(), env, d, maxOf(1, ((widthDp - 2 * PageLayout.BOX_PAD_X) * d).roundToInt()))
        val lines = g.lines.map { l -> e.blockIndexAt(l.start, false) to (t.y + PageLayout.BOX_PAD_Y + l.top / d) }
        val tops = PictureBox.blockTops(lines)
        PictureBox.putBackIndex(tops, me.y, (tops.maxOfOrNull { it.first } ?: -1) + 1)
    }
}

/**
 * The edited box's text view and phase B: drag a picture out (tablet canvas), the image bar's Float on page (tablet canvas) and
 * Put back in text (every layout), Escape on a selected picture (its box selected), a picture box emptied by Delete (it goes).
 * Called from the editor's update, so the callbacks see the page as it is now.
 */
internal fun wirePictures(v: BoxTextView, pe: PictureEdit?, ec: EditContext, env: PageEnv, actions: ShellActions, selection: BoxSelection?) {
    val canType = env.pageId != null && !env.selecting
    if (pe == null || !canType) {
        v.pictureBox = false
        v.onPictureDrop = null
        v.onPictureMove = null
        v.onPictureFloat = null
        v.onPicturePutBack = null
        v.onPictureEscape = null
        v.onPictureEmptied = null
        return
    }
    val d = v.resources.displayMetrics.density
    val id = pe.boxId
    val hooks = pe.canvas
    v.pictureBox = pe.pictureBox
    v.onPictureDrop = hooks?.let { h ->
        { drop: PictureDrop ->
            dropPicture(actions, env, ec, id, drop.index, drop.wx, drop.wy, d) {
                if (pe.pictureBox) {
                    // The picture box itself moves (the text view sits the box's inset up and left of the picture: same delta).
                    val (nx, ny) = BoxGeom.moved(h.x, h.y, (drop.dx / d).toDouble(), (drop.dy / d).toDouble(), h.ruled)
                    if (nx != h.x || ny != h.y) h.onCommit(BoxDrag(id, nx, ny, h.w, moved = true)) else h.onPreview(null)
                } else {
                    val (cx, cy) = BoxGeom.clampPos(h.x + drop.left / d, h.y + drop.top / d)
                    actions.moveImage(id, drop.index, ImageTarget.Canvas(cx, cy, (drop.width / d).toDouble()))
                }
            }
        }
    }
    v.onPictureMove = hooks?.let { h ->
        { dx: Float, dy: Float ->
            if (dx == 0f && dy == 0f) {
                h.onPreview(null)
            } else {
                val (nx, ny) = BoxGeom.moved(h.x, h.y, (dx / d).toDouble(), (dy / d).toDouble(), h.ruled)
                h.onPreview(BoxDrag(id, nx, ny, h.w, moved = true))
            }
        }
    }
    v.onPictureFloat = if (hooks != null && !pe.pictureBox) {
        { index: Int, left: Float, top: Float, width: Float ->
            val (cx, cy) = BoxGeom.clampPos(hooks.x + left / d, hooks.y + top / d)
            actions.moveImage(id, index, ImageTarget.Canvas(cx, cy, (width / d).toDouble()))
        }
    } else {
        null
    }
    v.onPicturePutBack = if (pe.pictureBox) {
        { index: Int -> putPictureBack(actions, env, ec, id, index, d) }
    } else {
        null
    }
    v.onPictureEscape = if (selection != null && BoxSelection.selectable(id)) {
        {
            actions.stopEditing()
            selection.selectOnly(id)
        }
    } else {
        null
    }
    v.onPictureEmptied = if (pe.pictureBox) {
        { actions.stopEditing() }
    } else {
        null
    }
}

/**
 * A picture box not being edited (docs/design/images.md): just its picture, no frame, background or inset, and its empty lines
 * not drawn; the box selection's border when selected. A tap edits it (the tap lands on the picture, which is selected), a long
 * press selects the box and opens its menu; on the tablet canvas ([hooks]) a long press then a move past 4 dp drags the box,
 * and let go over another box's text the picture joins that text at the drop line (one `moveImage`).
 */
@Composable
internal fun PictureBoxView(boxId: String, nodes: List<ContentNode>, env: PageEnv, modifier: Modifier, hooks: PictureHooks?) {
    val p = env.palette
    val ec = LocalEditContext.current
    val actions = LocalPageActions.current
    val sel = LocalBoxSelection.current
    val selNow by rememberUpdatedState(sel)
    val ecNow by rememberUpdatedState(ec)
    val envNow by rememberUpdatedState(env)
    val hooksNow by rememberUpdatedState(hooks)
    val d = LocalDensity.current.density
    val holder = remember(boxId) { CoordsHolder() }
    val picture = pictureNode(nodes)
    val selected = sel?.isSelected(boxId) == true
    val padX = PageLayout.BOX_PAD_X * d
    val padY = PageLayout.BOX_PAD_Y * d
    val press: Modifier = if (hooks == null) {
        Modifier.pointerInput(boxId) {
            detectTapGestures(
                onLongPress = { o ->
                    val s = selNow
                    if (s != null && BoxSelection.selectable(boxId)) {
                        if (ecNow.editing != null) actions.stopEditing()
                        s.longPressBox(boxId, o.x.toInt(), o.y.toInt())
                    }
                },
            ) { o -> if (selNow?.tapBox(boxId) != true) actions.startEditing(boxId, o.x + padX, o.y + padY) }
        }
    } else {
        Modifier.pointerInput(boxId) {
            awaitEachGesture {
                val down = awaitFirstDown()
                down.consume()
                var cancelled = false
                val up = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                    waitForUpOrCancellation().also { if (it == null) cancelled = true }
                }
                if (up != null) {
                    up.consume()
                    if (selNow?.tapBox(boxId) != true) actions.startEditing(boxId, down.position.x + padX, down.position.y + padY)
                    return@awaitEachGesture
                }
                if (cancelled) return@awaitEachGesture
                // Held: a move past 4 dp drags the box, a release without one is the long press (select, menu).
                val c0 = holder.coords
                val startWin = if (c0 != null && c0.isAttached) c0.localToWindow(down.position) else null
                val start = hooksNow
                var live = false
                var last: BoxDrag? = null
                var endWin: Offset? = null
                while (true) {
                    val e = awaitPointerEvent()
                    val ch = e.changes.firstOrNull { it.id == down.id } ?: break
                    val c = holder.coords
                    val win = if (c != null && c.isAttached) c.localToWindow(ch.position) else null
                    if (!ch.pressed) {
                        ch.consume()
                        endWin = win
                        break
                    }
                    if (startWin == null || win == null || start == null) continue
                    val total = win - startWin
                    if (!live && PictureBox.dragging(total.x, total.y, PictureBox.DRAG_SLOP * d)) {
                        live = true
                        selNow?.closeMenu()
                    }
                    if (live) {
                        ch.consume()
                        val (nx, ny) = BoxGeom.moved(start.x, start.y, (total.x / d).toDouble(), (total.y / d).toDouble(), start.ruled)
                        val bd = BoxDrag(boxId, nx, ny, start.w, moved = true)
                        last = bd
                        start.onPreview(bd)
                    }
                }
                if (!live) {
                    val s = selNow
                    if (s != null && BoxSelection.selectable(boxId)) {
                        if (ecNow.editing != null) actions.stopEditing()
                        s.longPressBox(boxId, down.position.x.toInt(), down.position.y.toInt())
                    }
                    return@awaitEachGesture
                }
                val bd = last
                val at = endWin
                val idx = pictureNode(nodes)?.first
                if (start == null || bd == null) return@awaitEachGesture
                if (at == null || idx == null) {
                    start.onCommit(bd)
                    return@awaitEachGesture
                }
                dropPicture(actions, envNow, ecNow, boxId, idx, at.x, at.y, d) {
                    if (bd.x != start.x || bd.y != start.y) start.onCommit(bd) else start.onPreview(null)
                }
            }
        }
    }
    Box(modifier) {
        Box(
            Modifier
                .fillMaxWidth()
                .testTag("box-$boxId")
                .onGloballyPositioned { holder.coords = it }
                .then(if (selected) Modifier.border(2.dp, p.accent, RoundedCornerShape(6.dp)) else Modifier)
                .then(press),
        ) {
            if (picture != null) Block(picture.second, env, BlockCtx()) else Spacer(Modifier.height((env.body * 1.7f).dp))
        }
        val m = sel?.menu
        if (sel != null && m is BoxMenu.OnBox && m.boxId == boxId) {
            ContextPopup(m.x, m.y, { sel.closeMenu() }) { BoxMenuCard(sel, actions, p, env.phone) }
        }
    }
}
