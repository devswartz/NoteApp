package com.notivelo.app.ink

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.InkShape
import com.notivelo.core.InkRect
import com.notivelo.core.inkDragMatrix
import com.notivelo.core.inkHandleAt
import com.notivelo.core.inkHandlePosition
import com.notivelo.core.inkTransformedFrame

/** The page's selected strokes, for the canvases and the bar (the page screen provides it from the page's state). */
val LocalInkPick = staticCompositionLocalOf { InkPick.None }

/** The core's frame maths ([SelectGeom]) through uniffi; the page has no zoom, so zoom is 1. */
object CoreSelectGeom : SelectGeom {
    private fun rect(f: InkFrame) = InkRect(f.minX, f.minY, f.maxX, f.maxY)

    override fun handleAt(frame: InkFrame, x: Float, y: Float): Int? = inkHandleAt(rect(frame), x, y, InkSelect.REACH, 1f)?.toInt()

    override fun dragMatrix(frame: InkFrame, handle: Int, x0: Float, y0: Float, x1: Float, y1: Float): FloatArray =
        inkDragMatrix(rect(frame), handle.toUByte(), x0, y0, x1, y1, true).toFloatArray()

    override fun transformed(frame: InkFrame, matrix: FloatArray): InkFrame? =
        inkTransformedFrame(rect(frame), matrix.toList())?.let { InkFrame(it.minX, it.minY, it.maxX, it.maxY) }

    override fun handlePosition(frame: InkFrame, handle: Int): FloatArray = inkHandlePosition(rect(frame), handle.toUByte(), 1f).toFloatArray()
}

/** The Select tool's gesture in flight: the lasso being drawn, and the matrix a handle drag would apply. */
@Stable
class InkSelectLive {
    var lasso by mutableStateOf(FloatArray(0))
    var matrix by mutableStateOf<FloatArray?>(null)

    fun clear() {
        lasso = FloatArray(0)
        matrix = null
    }
}

/**
 * The Select tool (ink bar open, Select chosen): a drag on a handle or the body of the frame moves, resizes or rotates the selection
 * ([onTransform] once, on lift, with the core's matrix); a drag elsewhere draws a lasso ([onLasso], page points, x y pairs); a tap
 * picks the topmost stroke there ([onTap]; nothing there clears). Who may draw is the pen's rule: a stylus or mouse, a finger with
 * "draw with finger" on. Page points as in [inkInput].
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun Modifier.inkSelectInput(
    ink: InkSettings,
    pick: InkPick,
    live: InkSelectLive,
    geom: SelectGeom,
    originX: Float,
    originY: Float,
    onLasso: (FloatArray) -> Unit,
    onTap: (Float, Float) -> Unit,
    onTransform: (FloatArray) -> Unit,
): Modifier {
    val lassoCb by rememberUpdatedState(onLasso)
    val tapCb by rememberUpdatedState(onTap)
    val transformCb by rememberUpdatedState(onTransform)
    val pickNow by rememberUpdatedState(pick)
    if (!ink.open || ink.kind != InkKind.Select) return this
    return pointerInput(ink.kind, ink.finger, originX, originY) {
        val d = density
        awaitPointerEventScope {
            while (true) {
                val ev = awaitPointerEvent(PointerEventPass.Initial)
                val down = ev.changes.firstOrNull { it.pressed && !it.previousPressed && !it.isConsumed } ?: continue
                if (InkGate.action(toolType(down.type), ink.finger) != InkAction.Draw) continue
                val x0 = InkSpace.point(down.position.x, d, originX)
                val y0 = InkSpace.point(down.position.y, d, originY)
                val frame = pickNow.frame
                val handle = if (pickNow.any && frame != null) geom.handleAt(frame, x0, y0) else null
                down.consume()
                val poly = ArrayList<Float>()
                poly.add(x0)
                poly.add(y0)
                var matrix: FloatArray? = null
                var cancelled = false
                live.clear()
                while (true) {
                    val e = awaitPointerEvent(PointerEventPass.Initial)
                    val c = e.changes.firstOrNull { it.id == down.id }
                    if (c == null) {
                        cancelled = true
                        break
                    }
                    c.consume()
                    val x = InkSpace.point(c.position.x, d, originX)
                    val y = InkSpace.point(c.position.y, d, originY)
                    if (handle != null && frame != null) {
                        matrix = geom.dragMatrix(frame, handle, x0, y0, x, y)
                        live.matrix = matrix
                    } else {
                        poly.add(x)
                        poly.add(y)
                        live.lasso = poly.toFloatArray()
                    }
                    if (!c.pressed) break
                }
                live.clear()
                if (cancelled) continue
                if (handle != null) {
                    val m = matrix
                    if (m != null && !InkSelect.isIdentity(m)) {
                        // Shown where it lands until the page comes back with the new strokes (the canvas clears it then).
                        live.matrix = m
                        transformCb(m)
                    }
                } else {
                    val pts = poly.toFloatArray()
                    if (InkSelect.isTap(pts)) tapCb(x0, y0) else lassoCb(pts)
                }
            }
        }
    }
}

/** The selection's frame with its handles (the frame as a drag would leave it), and the lasso being drawn; page points from the surface's origin. */
fun DrawScope.drawInkSelection(pick: InkPick, live: InkSelectLive, geom: SelectGeom, originX: Float, originY: Float, accent: Color, paper: Color) {
    val d = density
    val ox = originX.dp.toPx()
    val oy = originY.dp.toPx()
    val lasso = live.lasso
    val base = pick.frame
    val m = live.matrix
    val shown = if (base != null && pick.any) (if (m != null) geom.transformed(base, m) else base) else null
    if (shown == null && lasso.size < 4) return
    withTransform({
        translate(ox, oy)
        scale(d, d, Offset.Zero)
    }) {
        if (shown != null) {
            drawRect(accent.copy(alpha = 0.06f), Offset(shown.minX, shown.minY), Size(shown.width, shown.height))
            drawRect(accent, Offset(shown.minX, shown.minY), Size(shown.width, shown.height), style = Stroke(width = 1.25f))
            for (h in 0..8) {
                val pos = geom.handlePosition(shown, h)
                if (pos.size < 2) continue
                val o = Offset(pos[0], pos[1])
                drawCircle(paper, 5f, o)
                drawCircle(accent, 5f, o, style = Stroke(width = 1.5f))
            }
        }
        if (lasso.size >= 4) {
            val path = Path()
            path.moveTo(lasso[0], lasso[1])
            var i = 2
            while (i < lasso.size) {
                path.lineTo(lasso[i], lasso[i + 1])
                i += 2
            }
            drawPath(path, accent, style = Stroke(width = 1.5f, join = StrokeJoin.Round))
        }
    }
}

/** The selected strokes as a drag would leave them: [shapes] filled through [matrix] (a b c d e f). */
fun DrawScope.drawInkTransformed(shapes: List<InkShape>, matrix: FloatArray, originX: Float, originY: Float, path: (FloatArray) -> Path) {
    if (shapes.isEmpty()) return
    val d = density
    val ox = originX.dp.toPx()
    val oy = originY.dp.toPx()
    val values = InkSelect.composeValues(matrix)
    withTransform({
        translate(ox, oy)
        scale(d, d, Offset.Zero)
        transform(Matrix(values))
    }) {
        for (s in shapes) drawPath(path(s.ops), Color(s.argb))
    }
}
