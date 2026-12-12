package com.notivelo.app.edit

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.ui.page.MenuCard
import com.notivelo.app.ui.page.MenuRow as PageMenuRow
import com.notivelo.app.ui.page.PageEnv
import com.notivelo.app.ui.page.PageLayout
import kotlin.math.roundToInt

/** The six dots of the web's grip (lucide GripVertical at 16 in a 20 x 24 grip, LOOK 4.5.5). */
@Composable
internal fun GripDots(color: Color, modifier: Modifier) {
    Canvas(modifier) {
        val s = 16.dp.toPx() / 24f
        val cx = size.width / 2f
        val cy = size.height / 2f
        for (x in listOf(9f, 15f)) for (y in listOf(5f, 12f, 19f)) {
            drawCircle(color, radius = 2f * s, center = Offset(cx + (x - 12f) * s, cy + (y - 12f) * s))
        }
    }
}

/**
 * The block grip beside the edited box's caret block (tablets; the web hides it on touch-only phones): drag it to move the
 * block, or the picked lines, within the box or into another box of the page; tap it for the block menu (Turn into task, Add line
 * below, Delete line; the web's block handle menu, Mac audit #31). A popup that does not take focus, so the keyboard stays with the box.
 */
@Composable
internal fun BlockGrip(view: BoxTextView, spec: GripSpec, boxId: String, env: PageEnv, actions: ShellActions) {
    val d = LocalDensity.current.density
    val p = env.palette
    val specNow by rememberUpdatedState(spec)
    val envNow by rememberUpdatedState(env)
    var dragging by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    // Where the popup was put (window px): the finger's window position is this plus its place in the grip.
    val at = remember { IntArray(2) }
    val provider = object : PopupPositionProvider {
        override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
            val x = anchorBounds.left + ((PageLayout.BOX_PAD_X - 24f) * d).roundToInt()
            val y = anchorBounds.top + (spec.top + (spec.rowHeight - 24f * d) / 2f).roundToInt()
            at[0] = x
            at[1] = y
            return IntOffset(x, y)
        }
    }
    Popup(popupPositionProvider = provider, properties = PopupProperties(focusable = false, clippingEnabled = false)) {
        Box(
            Modifier
                .size(20.dp, 24.dp)
                .clip(RoundedCornerShape(5.dp))
                .background(if (dragging) p.bgHover else Color.Transparent)
                .testTag("block-grip")
                // A mouse: the open hand over the grip, the closed hand while the block is held (the web's grab / grabbing).
                .pointerHoverIcon(PointerIcon(if (dragging) android.view.PointerIcon.TYPE_GRABBING else android.view.PointerIcon.TYPE_GRAB))
                .pointerInput(boxId) { detectTapGestures { menu = !menu } }
                .pointerInput(boxId) {
                    var start = Offset.Zero
                    var total = Offset.Zero
                    var from = 0
                    detectDragGestures(
                        onDragStart = { o ->
                            menu = false
                            start = Offset(at[0] + o.x, at[1] + o.y)
                            total = Offset.Zero
                            from = specNow.from
                            dragging = true
                            view.beginBlockDrag(from)
                        },
                        onDrag = { ch, delta ->
                            ch.consume()
                            total += delta
                            val f = start + total
                            view.dragOver(f.x, f.y)
                        },
                        onDragEnd = {
                            dragging = false
                            view.endBlockDrag()
                            dropBlock(view, boxId, from, start + total, envNow, d, actions)
                        },
                        onDragCancel = {
                            dragging = false
                            view.endBlockDrag()
                        },
                    )
                },
        ) {
            GripDots(if (dragging) p.text2 else p.textMuted.copy(alpha = p.textMuted.alpha * 0.6f), Modifier.size(20.dp, 24.dp))
        }
        if (menu) {
            val down = with(LocalDensity.current) { 26.dp.roundToPx() }
            Popup(offset = IntOffset(0, down), onDismissRequest = { menu = false }, properties = PopupProperties(focusable = false)) {
                MenuCard(p, tag = "block-menu") {
                    PageMenuRow("Turn into task", Ic.squareCheckBig, p, null, false, true, "block-turn-into-task") { menu = false; view.turnLineIntoTask() }
                    PageMenuRow("Add line below", Ic.plus, p, null, false, true, "block-add-line") { menu = false; view.addLineBelow() }
                    Spacer(Modifier.padding(vertical = 6.dp).fillMaxWidth().height(1.dp).background(p.border))
                    PageMenuRow("Delete line", Ic.trash, p, null, true, true, "block-delete-line") { menu = false; view.deleteCaretLine() }
                }
            }
        }
    }
}

/** The grip let go at window px [f]: in this box a move here, on another box a move there (one undo step), elsewhere nothing. */
private fun dropBlock(view: BoxTextView, boxId: String, from: Int, f: Offset, env: PageEnv, d: Float, actions: ShellActions) {
    val target = BlockDrag.hit(BlockDrag.boxes, f, boxId) ?: return
    if (target == boxId) {
        view.dropHere(from, f.x, f.y)
        return
    }
    val bounds = BlockDrag.boxes[target] ?: return
    actions.moveBlockToBox(target, from) { e ->
        // The target box's text laid out as the edited box would lay it out, from its drawn place on the page.
        val padX = PageLayout.BOX_PAD_X * d
        val padY = PageLayout.BOX_PAD_Y * d
        val widthPx = maxOf(1, (bounds.width - 2 * padX).roundToInt())
        val g = BoxLayoutBuilder.build(e.render(), env, d, widthPx)
        BlockDrag.dropSpot(g, e, f.y - bounds.top - padY)?.let { it.offset to it.after }
    }
}
