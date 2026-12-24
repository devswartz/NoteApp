package com.notivelo.app.ui.page

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.ui.tappable
import com.notivelo.core.BoxContent
import com.notivelo.core.ContentNode
import com.notivelo.core.NodeKind
import com.notivelo.core.PageBox
import java.text.Normalizer

/**
 * Find in page (Page options › Find in page…, Ctrl+F with a keyboard; the Mac's `PageFind.swift`): a bar over the page that finds
 * text in its boxes, case- and accent-insensitive, in reading order. Enter (Ctrl+G, F3) goes to the next match, Shift+Enter
 * (Shift+Ctrl+G, Shift+F3) to the previous one, Esc or Done closes it. The all-pages search stays on Ctrl+K and Ctrl+Shift+F.
 */
object PageFind {
    var open by mutableStateOf(false)
        private set
    var query by mutableStateOf("")
    var index by mutableStateOf(0)

    /** How many matches the open page has (the page screen counts them). */
    var count by mutableStateOf(0)

    /** Moves when Ctrl+F is pressed again with the bar open: the field takes the keyboard again. */
    var focusTick by mutableStateOf(0)
        private set

    fun show() {
        open = true
        focusTick++
    }

    fun close() {
        open = false
        index = 0
        count = 0
    }

    /** Next (+1) or previous (-1) match, wrapping round; opens the bar when it is closed. */
    fun step(by: Int) {
        if (!open) {
            show()
            return
        }
        if (count == 0) return
        index = ((index + by) % count + count) % count
    }
}

/** One match: the box, the run of text it is in (a paragraph, a heading, a task's title) and where in it. */
data class FindMatch(val boxId: String, val segment: String, val start: Int, val end: Int)

/** The matches as drawn: the query and the current match ([index] moves even when it lands on the same one again). */
class FindMarks(val query: String, val current: FindMatch?, val index: Int) {
    /** The matches in one run of text of [box], and the current one if it is there. */
    fun hits(box: String, text: String): FindHits? {
        val ranges = PageFindRules.find(text, query)
        if (ranges.isEmpty()) return null
        val c = current?.takeIf { it.boxId == box && it.segment == text }
        return FindHits(ranges, c?.let { m -> ranges.firstOrNull { it.first == m.start } })
    }
}

class FindHits(val ranges: List<IntRange>, val current: IntRange?)

/** The find bar's marks for the page's boxes (null: closed or nothing typed). */
val LocalPageFind = compositionLocalOf<FindMarks?> { null }

/** The box the blocks being drawn belong to (find marks are per box). */
val LocalFindBox = compositionLocalOf<String?> { null }

/** Pure: folding, finding and the page's runs of text. Tested in `PageFindTest`-style unit tests. */
object PageFindRules {
    /** [s] lowercased with its accents taken off, and for each folded char the index of the char it came from. */
    fun fold(s: String): Pair<String, IntArray> {
        val out = StringBuilder(s.length)
        val map = ArrayList<Int>(s.length)
        var i = 0
        while (i < s.length) {
            val cp = s.codePointAt(i)
            val n = Character.charCount(cp)
            val decomposed = Normalizer.normalize(s.substring(i, i + n), Normalizer.Form.NFD)
            for (ch in decomposed) {
                if (Character.getType(ch) == Character.NON_SPACING_MARK.toInt()) continue
                out.append(ch.lowercaseChar())
                map.add(i)
            }
            i += n
        }
        return out.toString() to map.toIntArray()
    }

    /** Where [query] is in [text] (case- and accent-insensitive, not overlapping), as ranges of [text]. */
    fun find(text: String, query: String): List<IntRange> {
        if (query.isBlank() || text.isEmpty()) return emptyList()
        val q = fold(query).first
        if (q.isEmpty()) return emptyList()
        val (folded, map) = fold(text)
        val out = ArrayList<IntRange>()
        var from = 0
        while (from <= folded.length - q.length) {
            val at = folded.indexOf(q, from)
            if (at < 0) break
            val start = map[at]
            val lastStart = map[at + q.length - 1]
            val end = lastStart + Character.charCount(text.codePointAt(lastStart))
            out += start until end
            from = at + q.length
        }
        return out
    }

    /** The runs of text of a box's blocks, in the order they are drawn ([text]: a run's text as drawn, [title]: a task's title). */
    fun segments(nodes: List<ContentNode>, text: (List<ContentNode>) -> String, title: (String) -> String?): List<String> {
        val out = ArrayList<String>()
        fun walk(list: List<ContentNode>) {
            for (n in list) when (n.kind) {
                NodeKind.Paragraph, NodeKind.DetailsSummary, NodeKind.Heading, NodeKind.CodeBlock ->
                    if (n.children.isNotEmpty()) text(n.children).takeIf { it.isNotEmpty() }?.let { out += it }
                NodeKind.Image, NodeKind.FileAttachment, NodeKind.HorizontalRule -> {}
                NodeKind.TaskRef -> {
                    val id = (n.attrs.firstOrNull { it.name == "taskId" }?.value as? com.notivelo.core.AttrValue.Text)?.value.orEmpty()
                    val t = title(id) ?: continue
                    if (t.isNotEmpty()) out += t
                    walk(n.children)
                }
                else -> walk(n.children)
            }
        }
        walk(nodes)
        return out
    }

    /** The page's boxes in reading order: top to bottom, then left to right. */
    fun order(boxes: List<PageBox>): List<String> = boxes.sortedWith(compareBy<PageBox>({ it.y }, { it.x })).map { it.id }

    /** Every match on the page, in reading order. */
    fun matches(order: List<String>, byId: Map<String, BoxContent>, query: String, text: (List<ContentNode>) -> String, title: (String) -> String?): List<FindMatch> {
        if (query.isBlank()) return emptyList()
        val out = ArrayList<FindMatch>()
        for (id in order) {
            val nodes = byId[id]?.nodes ?: continue
            for (seg in segments(nodes, text, title)) {
                for (r in find(seg, query)) out += FindMatch(id, seg, r.first, r.last + 1)
            }
        }
        return out
    }
}

/** Every match on the page drawn with the page's blocks (what [PageFindRules.matches] needs from them). */
internal fun pageMatches(boxes: List<PageBox>, content: List<BoxContent>, query: String, env: PageEnv): List<FindMatch> {
    val byId = content.associateBy { it.boxId ?: "default" }
    val hidden = if (env.hideDone) content.flatMap { c -> HiddenTasks.of(c.nodes) { env.tasks[it]?.done } }.toSet() else emptySet()
    return PageFindRules.matches(
        PageFindRules.order(PageLayout.withDefault(boxes, content)), byId, query,
        { children -> inlineString(children, env, BlockCtx(), env.body, 400).text },
        { id -> env.tasks[id]?.takeUnless { id in hidden }?.title },
    )
}

private val MATCH = Color(250 / 255f, 204 / 255f, 21 / 255f, 0.38f)
private val CURRENT = Color(249 / 255f, 115 / 255f, 22 / 255f, 0.6f)

/** A run of text with its find marks, the modifier that scrolls the current match into view, and what to do with its layout. */
class FoundText(val text: AnnotatedString, val modifier: Modifier, val onLayout: (TextLayoutResult) -> Unit)

private val noLayout: (TextLayoutResult) -> Unit = {}

/** [text] marked where the find bar's query is (the current match stronger, and scrolled into view). */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun findMarked(text: AnnotatedString): FoundText {
    val marks = LocalPageFind.current
    val box = LocalFindBox.current
    val hits = if (marks != null && box != null) marks.hits(box, text.text) else null
    val painted = if (hits == null) text else buildAnnotatedString {
        append(text)
        for (r in hits.ranges) addStyle(SpanStyle(background = if (r == hits.current) CURRENT else MATCH), r.first, r.last + 1)
    }
    val requester = remember { BringIntoViewRequester() }
    val layout = remember { mutableStateOf<TextLayoutResult?>(null) }
    val cur = hits?.current
    if (cur != null && marks != null) {
        LaunchedEffect(cur, marks.index, box) {
            withFrameNanos { }
            val l = layout.value
            val rect = try {
                if (l == null) null else {
                    val a = l.getBoundingBox(cur.first)
                    val b = l.getBoundingBox(cur.last)
                    Rect(minOf(a.left, b.left), minOf(a.top, b.top), maxOf(a.right, b.right), maxOf(a.bottom, b.bottom)).inflate(24f)
                }
            } catch (e: Exception) {
                null
            }
            requester.bringIntoView(rect)
        }
    }
    return FoundText(painted, if (marks != null) Modifier.bringIntoViewRequester(requester) else Modifier, if (marks != null) { r -> layout.value = r } else noLayout)
}

/** The find bar, top right over the page: the field, "2 of 5" (or No matches), previous, next, Done. */
@Composable
fun PageFindBar(p: Palette, phone: Boolean, modifier: Modifier = Modifier) {
    val fieldW = if (phone) 116.dp else 170.dp
    val focus = remember { FocusRequester() }
    val shape = RoundedCornerShape(8.dp)
    val count = PageFind.count
    Row(
        modifier
            .padding(top = 8.dp, end = if (phone) 8.dp else 16.dp)
            .shadow(12.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .height(40.dp)
            .padding(horizontal = 10.dp)
            .testTag("page-find"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        LIcon(Ic.search, 14.dp, p.textMuted)
        val label = stringResource(R.string.find_inPage)
        Box(Modifier.width(fieldW), contentAlignment = Alignment.CenterStart) {
            if (PageFind.query.isEmpty()) WText(label, 13.5f, p.textPlaceholder)
            BasicTextField(
                value = PageFind.query,
                onValueChange = { PageFind.query = it; PageFind.index = 0 },
                singleLine = true,
                textStyle = WebType.style(13.5f, 400, 1.3f).copy(color = p.text),
                cursorBrush = SolidColor(p.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { PageFind.step(1) }),
                modifier = Modifier
                    .width(fieldW)
                    .focusRequester(focus)
                    .semantics { contentDescription = label }
                    .onPreviewKeyEvent { e ->
                        if (e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                        when (e.key) {
                            Key.Enter, Key.NumPadEnter -> { PageFind.step(if (e.isShiftPressed) -1 else 1); true }
                            Key.Escape -> { PageFind.close(); true }
                            else -> false
                        }
                    }
                    .testTag("page-find-field"),
            )
        }
        if (PageFind.query.isNotEmpty()) {
            WText(
                if (count == 0) stringResource(R.string.find_noMatches) else stringResource(R.string.find_count, (PageFind.index + 1).toString(), count.toString()),
                12f, p.textMuted,
            )
        }
        FindButton(Ic.chevronUp, stringResource(R.string.find_previous), count > 0, p, "page-find-previous") { PageFind.step(-1) }
        FindButton(Ic.chevronDown, stringResource(R.string.find_next), count > 0, p, "page-find-next") { PageFind.step(1) }
        Box(Modifier.tappable { PageFind.close() }.padding(horizontal = 4.dp, vertical = 6.dp).testTag("page-find-done")) {
            WText(stringResource(R.string.find_done), 13f, p.accent, weight = 500)
        }
    }
    LaunchedEffect(PageFind.focusTick) {
        try { focus.requestFocus() } catch (e: Exception) { }
    }
}

@Composable
private fun FindButton(icon: Int, label: String, enabled: Boolean, p: Palette, tag: String, onClick: () -> Unit) {
    Box(
        Modifier.size(28.dp).alpha(if (enabled) 1f else 0.4f).then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .semantics { contentDescription = label }.testTag(tag),
        contentAlignment = Alignment.Center,
    ) { LIcon(icon, 14.dp, p.text2) }
}
