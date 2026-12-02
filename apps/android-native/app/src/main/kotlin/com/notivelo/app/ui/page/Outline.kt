package com.notivelo.app.ui.page

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.edit.LocalPageActions
import com.notivelo.app.edit.OutlineJump
import com.notivelo.app.look.WText
import com.notivelo.core.BoxContent
import com.notivelo.core.ContentNode
import com.notivelo.core.NodeKind
import kotlinx.coroutines.launch

/** A heading of the page: its box, its place among that box's non-empty headings, level and words. */
data class PageHeading(val boxId: String, val index: Int, val level: Int, val text: String)

/**
 * The page outline (the web's `Outline.tsx`, LOOK 4.5.4): the headings of every box in reading order, shown on tablets when
 * the page has 3 or more, as a strip of bars at the canvas's right edge that opens into a list; a tap on a heading scrolls to
 * its box and puts the caret at the heading.
 */
object PageOutline {
    /** The non-empty headings of [boxes] (in reading order) from their drawn content (inside callouts and toggles too). */
    fun items(boxes: List<PlacedBox>, content: Map<String, BoxContent>): List<PageHeading> {
        val out = ArrayList<PageHeading>()
        for (b in boxes.sortedWith(compareBy({ it.y }, { it.x }))) {
            var index = 0
            fun walk(nodes: List<ContentNode>) {
                for (n in nodes) {
                    if (n.kind == NodeKind.Heading) {
                        val t = text(n).trim()
                        if (t.isNotEmpty()) out += PageHeading(b.id, index++, n.num("level")?.toInt() ?: 1, t)
                    } else {
                        walk(n.children)
                    }
                }
            }
            walk(content[b.id]?.nodes.orEmpty())
        }
        return out
    }

    private fun text(n: ContentNode): String = buildString {
        fun add(m: ContentNode) {
            if (m.kind == NodeKind.Text) for (r in m.runs) append(r.text)
            for (c in m.children) add(c)
        }
        add(n)
    }

    /**
     * The heading in view: the first heading of the last box that starts above the top of the view (+ 96, as the web). Only
     * box tops are known here, so headings further down a box count from their box.
     */
    fun active(items: List<PageHeading>, boxTop: Map<String, Float>, viewTop: Float): Int {
        var current = 0
        items.forEachIndexed { i, h ->
            val first = i == 0 || items[i - 1].boxId != h.boxId
            if (first && (boxTop[h.boxId] ?: Float.MAX_VALUE) <= viewTop + 96f) current = i
        }
        return current
    }
}

@Composable
internal fun OutlineRail(items: List<PageHeading>, placed: List<PlacedBox>, scroll: ScrollState, env: PageEnv, modifier: Modifier, startOpen: Boolean = false) {
    if (items.size < 3) return
    val p = env.palette
    val d = LocalDensity.current.density
    val actions = LocalPageActions.current
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(startOpen) }
    val boxTop = placed.associate { it.id to it.y }
    val active = PageOutline.active(items, boxTop, scroll.value / d)
    val minLevel = items.minOf { it.level }
    val jump: (PageHeading) -> Unit = { h ->
        open = false
        val y = boxTop[h.boxId] ?: 0f
        scope.launch { scroll.animateScrollTo(((y - 24f) * d).toInt().coerceAtLeast(0)) }
        OutlineJump.pending = h.boxId to h.index
        actions.startEditing(h.boxId, -1f, -1f)
    }
    val shape = RoundedCornerShape(8.dp)
    if (!open) {
        // The strip: 16 x 2 bars, 12 apart, right-aligned in a 28 wide column, 8 from the edge.
        Column(modifier.padding(top = 72.dp, end = 8.dp).width(28.dp).padding(vertical = 4.dp).testTag("outline-rail").clickable { open = true }) {
            items.forEachIndexed { i, _ ->
                Box(Modifier.fillMaxWidth().height(12.dp).padding(end = 4.dp, top = 5.dp, bottom = 5.dp)) {
                    Box(
                        Modifier.align(androidx.compose.ui.Alignment.CenterEnd).width(16.dp).height(2.dp).clip(RoundedCornerShape(1.dp))
                            .background(if (i == active) p.accent else p.borderStrong),
                    )
                }
            }
        }
    } else {
        Column(
            modifier.padding(top = 72.dp, end = 8.dp).width(240.dp).heightIn(max = 480.dp)
                .shadow(12.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                .background(p.bgElevated, shape).border(1.dp, p.border, shape).padding(6.dp)
                .verticalScroll(rememberScrollState()).testTag("outline-card"),
        ) {
            Box(Modifier.fillMaxWidth().clickable { open = false }.padding(start = 8.dp, top = 4.dp, bottom = 6.dp)) {
                WText("ON THIS PAGE", 11f, p.textMuted, weight = 600, tracking = 0.05f)
            }
            items.forEachIndexed { i, h ->
                val indent: Dp = (8 + (h.level - minLevel) * 12).dp
                Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(5.dp)).clickable { jump(h) }.padding(start = indent, end = 8.dp, top = 4.dp, bottom = 4.dp)) {
                    WText(h.text, 12.5f, if (i == active) p.accent else p.text2, lineHeight = 1.35f)
                }
            }
        }
    }
}
