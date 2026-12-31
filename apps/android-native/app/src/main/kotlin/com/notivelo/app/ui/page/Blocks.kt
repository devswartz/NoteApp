package com.notivelo.app.ui.page

import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.hoverable
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notivelo.app.data.AssigneeState
import com.notivelo.app.data.Due
import com.notivelo.app.data.DueTone
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.PagePalettes
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.initialsColor
import com.notivelo.app.look.initialsOf
import com.notivelo.app.look.parseHex
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.text.TextLayoutResult
import com.notivelo.app.edit.CodeHighlight
import com.notivelo.app.edit.LocalPageActions
import com.notivelo.app.edit.TitlePress
import com.notivelo.app.media.MediaSizing
import com.notivelo.app.ui.tappable
import com.notivelo.core.AttrValue
import com.notivelo.core.ContentNode
import com.notivelo.core.Mark
import com.notivelo.core.NodeKind
import com.notivelo.core.Task
import java.time.LocalDate
import androidx.compose.ui.platform.testTag

/** What the blocks need besides their content: the page's palette, the layout (phone sizes), and who and what they refer to. */
@Immutable
class PageEnv(
    val palette: Palette,
    val phone: Boolean,
    val tasks: Map<String, Task> = emptyMap(),
    /** Page titles by id, for page links. */
    val pageTitles: Map<String, String> = emptyMap(),
    val meId: String? = null,
    val meName: String = "",
    val meColor: String = "#6366f1",
    val today: LocalDate = LocalDate.now(),
    /** Pictures of the page; null in the look scenes (images stay placeholders). */
    val media: com.notivelo.app.media.MediaCache? = null,
    /** Task model: the pending cut (drawn faded, dashed) and the note's picked task lines (accent wash). */
    val cut: Set<String> = emptySet(),
    val picked: Set<String> = emptySet(),
    /** The page these blocks are on (the line menu's Select, Copy's source); null in the look scenes. */
    val pageId: String? = null,
    /** The task model's calls are on (the server has `tasks2`) and the page can be edited here. */
    val taskModel: Boolean = false,
    /** The Task menu's "Select tasks" mode is on: select boxes in place of the ticks, a tap on a line picks it. */
    val selecting: Boolean = false,
    /** The Task menu's "Show completed tasks" is off for this page: completed task lines and their notes are not drawn. */
    val hideDone: Boolean = false,
    /** Every tag the user's workspaces have (a task line shows its own as pills, TaskLineTags.kt). */
    val tags: List<com.notivelo.core.TaskTag> = emptyList(),
    /** Who each task's assignee is (by task id; data/TaskPeople.kt). */
    val assignees: Map<String, AssigneeState> = emptyMap(),
) {
    fun with(palette: Palette) = PageEnv(palette, phone, tasks, pageTitles, meId, meName, meColor, today, media, cut, picked, pageId, taskModel, selecting, hideDone, tags, assignees)
    /** 16, phones 16.5 (LOOK.md 2.3); headings are em-based and scale with it. */
    val body: Float get() = if (phone) 16.5f else 16f
}

/** The inheritable bits of a block's surroundings. */
@Immutable
data class BlockCtx(
    val color: Color? = null,
    val checked: Boolean = false,
    val weight: Int = 400,
    val bulletDepth: Int = 0,
)

private fun ContentNode.attr(name: String): AttrValue? = attrs.firstOrNull { it.name == name }?.value
internal fun ContentNode.str(name: String): String? = (attr(name) as? AttrValue.Text)?.value
internal fun ContentNode.num(name: String): Double? = (attr(name) as? AttrValue.Number)?.value
internal fun ContentNode.bool(name: String): Boolean? = (attr(name) as? AttrValue.Bool)?.value

/** CSS margins (top, bottom) of a block at 16 px, as `BoxTextRenderer.margins`. */
internal fun margins(n: ContentNode, body: Float): Pair<Float, Float> = when (n.kind) {
    NodeKind.Heading -> when (n.num("level")?.toInt() ?: 1) {
        1 -> 33.6f to 8.4f
        2 -> 23.76f to 5.4f
        else -> 17.92f to 3.58f
    }
    NodeKind.BulletList, NodeKind.OrderedList, NodeKind.TaskList -> 4.8f to 4.8f
    NodeKind.Blockquote, NodeKind.Callout, NodeKind.CodeBlock, NodeKind.Image -> 9.6f to 9.6f
    NodeKind.Table -> 12.8f to 12.8f
    NodeKind.FileAttachment -> 6.4f to 6.4f
    else -> 0f to 0f
}

/** Blocks one under the other with CSS's collapsing margins (the larger of two neighbours' wins). */
@Composable
fun BlockList(
    nodes: List<ContentNode>,
    env: PageEnv,
    ctx: BlockCtx = BlockCtx(),
    modifier: Modifier = Modifier,
    trimBottom: Boolean = false,
) {
    Column(modifier) {
        var prevBottom = 0f
        var prevTable = false
        for (n in nodes) {
            val (top, bottom) = margins(n, env.body)
            // A table sits in a wrapper on the web, so its margins do not collapse with its neighbours'.
            val isTable = n.kind == NodeKind.Table
            val gap = if (isTable || prevTable) prevBottom + top else maxOf(prevBottom, top)
            prevTable = isTable
            if (gap > 0f) Spacer(Modifier.height(gap.dp))
            Block(n, env, ctx)
            prevBottom = bottom
        }
        if (!trimBottom && prevBottom > 0f) Spacer(Modifier.height(prevBottom.dp))
    }
}

@Composable
fun Block(n: ContentNode, env: PageEnv, ctx: BlockCtx) {
    val body = env.body
    when (n.kind) {
        NodeKind.Paragraph, NodeKind.DetailsSummary -> InlineText(n.children, env, ctx, body, if (n.kind == NodeKind.DetailsSummary) 500 else ctx.weight, 1.7f)
        NodeKind.Heading -> {
            val level = n.num("level")?.toInt() ?: 1
            val base = when (level) { 1 -> 28f; 2 -> 21.6f; else -> 17.92f }
            val size = base * body / 16f * (if (level == 1 && body > 16f) 1.045f else 1f)
            val lh = when (level) { 1 -> 1.3f; 2 -> 1.35f; else -> 1.7f }
            val tracking = when (level) { 1 -> -0.02f; 2 -> -0.01f; else -> 0f }
            InlineText(n.children, env, ctx, size, 700, lh, tracking)
        }
        NodeKind.Blockquote -> Quote(n, env, ctx)
        NodeKind.CodeBlock -> CodeBlock(n, env)
        NodeKind.HorizontalRule -> Box(Modifier.fillMaxWidth().height(45.8.dp).drawBehind {
            drawRect(env.palette.border, Offset(0f, 22.4.dp.toPx()), Size(size.width, 1.dp.toPx()))
        })
        NodeKind.BulletList -> BulletList(n, env, ctx)
        NodeKind.OrderedList -> OrderedList(n, env, ctx)
        NodeKind.TaskList -> CheckList(n, env, ctx)
        NodeKind.Callout -> Callout(n, env, ctx)
        NodeKind.Details -> Toggle(n, env, ctx)
        NodeKind.Table -> TableBlock(n, env)
        NodeKind.Image -> ImageBlock(n, env)
        NodeKind.FileAttachment -> FileCard(n, env)
        NodeKind.TaskRef -> TaskLine(n, env, ctx)
        else -> BlockList(n.children, env, ctx)
    }
}

// Inline -------------------------------------------------------------------------------------------------------

private const val PAGE_LINK_ICON = "pl"

internal fun inlineString(children: List<ContentNode>, env: PageEnv, ctx: BlockCtx, size: Float, weight: Int, mono: Boolean = false): AnnotatedString {
    val p = env.palette
    return buildAnnotatedString {
        for (node in children) {
            when (node.kind) {
                NodeKind.Text -> for (run in node.runs) {
                    var w = weight
                    var italic = false
                    var code = mono
                    var color: Color = ctx.color ?: p.text
                    var bg: Color = Color.Unspecified
                    var underline = false
                    var strike = false
                    var href: String? = null
                    if (ctx.checked) {
                        color = p.textMuted
                        strike = true
                    }
                    for (m in run.marks) when (m) {
                        is Mark.Bold -> w = 700
                        is Mark.Italic -> italic = true
                        is Mark.Code -> code = true
                        is Mark.Underline -> underline = true
                        is Mark.Strike -> strike = true
                        is Mark.TextColor -> PagePalettes.textColor(p, m.color)?.let { color = it }
                        is Mark.Highlight -> bg = PagePalettes.highlight(p, m.color)
                        is Mark.Link -> {
                            color = p.accent
                            underline = true
                            href = m.href
                        }
                        is Mark.Comment -> {
                            bg = Color(250 / 255f, 204 / 255f, 21 / 255f, 0.28f)
                            underline = true
                        }
                        else -> {}
                    }
                    if (code && !mono && bg == Color.Unspecified) bg = p.bgHover
                    val deco = when {
                        underline && strike -> TextDecoration.combine(listOf(TextDecoration.Underline, TextDecoration.LineThrough))
                        underline -> TextDecoration.Underline
                        strike -> TextDecoration.LineThrough
                        else -> null
                    }
                    // A link's address on its text, for a tap or long-press on it (NoteLinks.kt).
                    if (href != null) pushStringAnnotation(LINK_HREF, href)
                    withStyle(
                        SpanStyle(
                            color = color,
                            fontWeight = FontWeight(w),
                            fontStyle = if (italic) FontStyle.Italic else FontStyle.Normal,
                            fontFamily = if (code) WebType.mono else WebType.family,
                            fontSize = if (code && !mono) (size * 0.88f).sp else size.sp,
                            background = bg,
                            textDecoration = deco,
                        ),
                    ) { append(run.text) }
                    if (href != null) pop()
                }
                NodeKind.HardBreak -> append("\n")
                NodeKind.Mention -> {
                    val mine = node.str("id") != null && node.str("id") == env.meId
                    withStyle(
                        SpanStyle(
                            color = if (mine) p.text else p.accent,
                            fontWeight = FontWeight.Medium,
                            background = if (mine) Color(250 / 255f, 204 / 255f, 21 / 255f, 0.35f) else p.accentSoft,
                        ),
                    ) { append(" @" + (node.str("label") ?: "") + " ") }
                }
                NodeKind.PageLink -> {
                    val target = node.str("pageId")
                    if (target != null) pushStringAnnotation(LINK_PAGE, target)
                    appendInlineContent(PAGE_LINK_ICON, "□")
                    withStyle(SpanStyle(color = p.text, fontWeight = FontWeight.Medium, textDecoration = TextDecoration.Underline)) {
                        append(" " + (env.pageTitles[target ?: ""] ?: "Page"))
                    }
                    if (target != null) pop()
                }
                is NodeKind.Unknown -> if ((node.kind as NodeKind.Unknown).name == "taskLink") {
                    // "Copy link" chip (task model): the task's tick and live title (the web's TaskLink.tsx).
                    val t = env.tasks[node.str("taskId") ?: ""]
                    val label = if (t == null) "☐ Task" else (if (t.done) "☑ " else "☐ ") + t.title.ifEmpty { "Untitled task" }
                    withStyle(SpanStyle(color = if (t?.done == true) p.textMuted else p.text, background = p.bgSubtle)) { append(" $label ") }
                } else {
                    withStyle(SpanStyle(color = p.textMuted)) { append("◻") }
                }
                else -> withStyle(SpanStyle(color = p.textMuted)) { append("◻") }
            }
        }
    }
}

@Composable
fun InlineText(
    children: List<ContentNode>,
    env: PageEnv,
    ctx: BlockCtx,
    size: Float,
    weight: Int = 400,
    lineHeight: Float = 1.7f,
    tracking: Float = 0f,
    modifier: Modifier = Modifier,
    mono: Boolean = false,
    codeLanguage: String? = null,
) {
    val p = env.palette
    if (children.isEmpty()) {
        // An empty line still takes its height.
        Spacer(modifier.height((size * lineHeight).dp))
        return
    }
    val plain = inlineString(children, env, ctx, size, weight, mono)
    val text = if (codeLanguage.isNullOrEmpty()) plain else highlightCode(plain, codeLanguage, p.dark)
    val icon = mapOf(
        PAGE_LINK_ICON to InlineTextContent(Placeholder((size * 0.95f).sp, (size * 0.95f).sp, PlaceholderVerticalAlign.TextCenter)) {
            LIcon(Ic.fileText, (size * 0.95f).dp, p.textMuted)
        },
    )
    // Find in page: the query marked, the current match scrolled into view (PageFind.kt).
    val found = findMarked(text)
    // Links: a tap opens, a long-press shows the link menu (NoteLinks.kt); the text's layout and place are kept for that.
    val laidOut = remember { arrayOfNulls<TextLayoutResult>(1) }
    val placed = remember { arrayOfNulls<LayoutCoordinates>(1) }
    val links = Modifier.noteLinkPresses(found.text, { laidOut[0] }, { placed[0] })
    Text(
        text = found.text,
        modifier = modifier.then(found.modifier).then(if (NoteLinks.has(found.text)) Modifier.onGloballyPositioned { placed[0] = it } else Modifier).then(links),
        color = ctx.color ?: p.text,
        style = WebType.style(size, weight, lineHeight, tracking).let { if (mono) it.copy(fontFamily = WebType.mono) else it },
        inlineContent = icon,
        onTextLayout = { r ->
            laidOut[0] = r
            found.onLayout(r)
        },
    )
}

// Containers -----------------------------------------------------------------------------------------------------

@Composable
private fun Quote(n: ContentNode, env: PageEnv, ctx: BlockCtx) {
    val p = env.palette
    Box(Modifier.fillMaxWidth().drawBehind { drawRect(p.borderStrong, Offset.Zero, Size(3.dp.toPx(), size.height)) }) {
        BlockList(n.children, env, ctx.copy(color = p.text2), Modifier.padding(start = 19.dp, top = 5.6.dp, bottom = 5.6.dp))
    }
}

private val codeNames = mapOf(
    "ts" to "TypeScript", "typescript" to "TypeScript", "js" to "JavaScript", "javascript" to "JavaScript", "py" to "Python",
    "swift" to "Swift", "rust" to "Rust", "json" to "JSON", "html" to "HTML", "css" to "CSS", "sh" to "Shell", "bash" to "Bash",
    "sql" to "SQL", "go" to "Go", "java" to "Java",
)

@Composable
private fun CodeBlock(n: ContentNode, env: PageEnv) {
    val p = env.palette
    val shape = RoundedCornerShape(8.dp)
    val lang = n.str("language") ?: ""
    Box(Modifier.fillMaxWidth().background(p.bgSubtle, shape).border(1.dp, p.border, shape)) {
        Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 9.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            WText(if (lang.isEmpty()) "Plain text" else (codeNames[lang.lowercase()] ?: lang), 12f, p.text2, lineHeight = 1.3f)
            WText("Copy", 12f, p.text2, lineHeight = 1.3f)
        }
        InlineText(n.children, env, BlockCtx(), 13.5f, 400, 1.7f, mono = true, modifier = Modifier.padding(start = 15.dp, end = 15.dp, top = 35.dp, bottom = 13.dp), codeLanguage = lang)
    }
}

/** A code block's text in the web's highlight.js colours (LOOK 1.6) for its language; plain when the language has none. */
internal fun highlightCode(s: AnnotatedString, language: String, dark: Boolean): AnnotatedString {
    val spans = CodeHighlight.spans(s.text, language.lowercase())
    if (spans.isEmpty()) return s
    return buildAnnotatedString {
        append(s)
        for (sp in spans) {
            if (sp.start < 0 || sp.end > s.length || sp.end <= sp.start) continue
            val italic = if (CodeHighlight.italic(sp.kind)) FontStyle.Italic else null
            addStyle(SpanStyle(color = Color(CodeHighlight.color(sp.kind, dark)), fontStyle = italic), sp.start, sp.end)
        }
    }
}

@Composable
private fun Callout(n: ContentNode, env: PageEnv, ctx: BlockCtx) {
    val p = env.palette
    val shape = RoundedCornerShape(8.dp)
    val emoji = n.str("emoji")?.takeIf { it.isNotEmpty() } ?: "💡"
    Box(Modifier.fillMaxWidth().background(p.bgSubtle, shape).border(1.dp, p.border, shape)) {
        Box(Modifier.padding(start = 13.dp, top = 13.dp).size(28.dp), contentAlignment = Alignment.Center) {
            Text(emoji, fontSize = 19.sp, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip)
        }
        BlockList(n.children, env, ctx, Modifier.padding(start = 51.dp, end = 15.dp, top = 13.dp, bottom = 13.dp))
    }
}

@Composable
private fun Toggle(n: ContentNode, env: PageEnv, ctx: BlockCtx) {
    val p = env.palette
    val open = n.bool("open") ?: false
    val summary = n.children.firstOrNull { it.kind == NodeKind.DetailsSummary }
    val content = n.children.firstOrNull { it.kind == NodeKind.DetailsContent }
    val lineH = (env.body * 1.7f).dp
    Column {
        Row {
            Canvas(Modifier.width(26.dp).height(lineH)) {
                val cy = size.height / 2
                val path = Path()
                if (open) {
                    path.moveTo(6.5.dp.toPx(), cy - 1.5.dp.toPx())
                    path.lineTo(15.5.dp.toPx(), cy - 1.5.dp.toPx())
                    path.lineTo(11.dp.toPx(), cy + 4.5.dp.toPx())
                } else {
                    path.moveTo(9.dp.toPx(), cy - 4.5.dp.toPx())
                    path.lineTo(9.dp.toPx(), cy + 4.5.dp.toPx())
                    path.lineTo(15.dp.toPx(), cy)
                }
                path.close()
                drawPath(path, p.textMuted, style = Fill)
            }
            if (summary != null) InlineText(summary.children, env, ctx, env.body, 500, 1.7f, modifier = Modifier.weight(1f).padding(top = 2.dp, bottom = 4.dp))
        }
        if (open && content != null) BlockList(content.children, env, ctx, Modifier.padding(start = 26.dp))
    }
}

// Lists ------------------------------------------------------------------------------------------------------------

@Composable
private fun BulletList(n: ContentNode, env: PageEnv, ctx: BlockCtx) {
    val p = env.palette
    val depth = ctx.bulletDepth
    val style = depth % 3
    val lineH = (env.body * 1.7f).dp
    Column {
        n.children.forEachIndexed { i, item ->
            Row {
                Canvas(Modifier.width(25.6.dp).height(lineH)) {
                    val cx = 13.1.dp.toPx()
                    val cy = size.height / 2 + 0.5.dp.toPx()
                    val r = 2.75.dp.toPx()
                    when (style) {
                        0 -> drawCircle(p.text, r, Offset(cx, cy))
                        1 -> drawCircle(p.text, r - 0.5.dp.toPx(), Offset(cx, cy), style = Stroke(1.dp.toPx()))
                        else -> drawRect(p.text, Offset(cx - r + 0.25.dp.toPx(), cy - r + 0.25.dp.toPx()), Size(2 * r - 0.5.dp.toPx(), 2 * r - 0.5.dp.toPx()))
                    }
                }
                BlockList(item.children, env, ctx.copy(bulletDepth = depth + 1), Modifier.weight(1f), trimBottom = i == n.children.lastIndex)
            }
        }
    }
}

@Composable
private fun OrderedList(n: ContentNode, env: PageEnv, ctx: BlockCtx) {
    val p = env.palette
    val depth = ctx.bulletDepth
    Column {
        n.children.forEachIndexed { i, item ->
            Row {
                Box(Modifier.width(25.6.dp).padding(end = 5.dp), contentAlignment = Alignment.TopEnd) {
                    WText(n.markers.getOrNull(i) ?: "${i + 1}.", env.body, p.text, lineHeight = 1.7f, maxLines = 1, align = androidx.compose.ui.text.style.TextAlign.End)
                }
                BlockList(item.children, env, ctx.copy(bulletDepth = depth + 1), Modifier.weight(1f), trimBottom = i == n.children.lastIndex)
            }
        }
    }
}

@Composable
private fun CheckList(n: ContentNode, env: PageEnv, ctx: BlockCtx) {
    val p = env.palette
    val lineH = env.body * 1.7f
    Column {
        n.children.forEachIndexed { i, item ->
            val checked = item.bool("checked") ?: false
            Row(Modifier.padding(start = 3.2.dp)) {
                Box(Modifier.padding(top = ((lineH - 15f) / 2f).dp).size(15.dp).drawBehind {
                    val r = CornerRadius(2.5.dp.toPx())
                    val inset = 0.5.dp.toPx()
                    val sz = Size(size.width - 2 * inset, size.height - 2 * inset)
                    if (checked) {
                        drawRoundRect(p.accent, Offset(inset, inset), sz, r)
                    } else {
                        drawRoundRect(p.bg, Offset(inset, inset), sz, r)
                        drawRoundRect(p.textMuted, Offset(inset, inset), sz, r, style = Stroke(1.dp.toPx()))
                    }
                }, contentAlignment = Alignment.Center) {
                    if (checked) LIcon(Ic.check, 11.dp, Color.White)
                }
                Spacer(Modifier.width(8.dp))
                BlockList(item.children, env, ctx.copy(checked = checked), Modifier.weight(1f), trimBottom = i == n.children.lastIndex)
            }
        }
    }
}

// Table, image, file --------------------------------------------------------------------------------------------------

@Composable
private fun TableBlock(n: ContentNode, env: PageEnv) {
    val p = env.palette
    // Merged cells (colspan / rowspan) take their slots of the grid; columns share the width equally.
    val cells = remember(n) { n.children.map { row -> row.children } }
    val flat = remember(cells) { cells.flatten() }
    val slots = remember(cells) {
        TableGrid.slots(cells.map { row -> row.map { (it.num("colspan")?.toInt() ?: 1) to (it.num("rowspan")?.toInt() ?: 1) } })
    }
    val cols = TableGrid.columns(slots)
    val rowCount = TableGrid.rows(slots)
    // Where the grid lines fell in the last layout, for the header tint and the inner borders.
    val xs = remember(n) { IntArray(cols + 1) }
    val ys = remember(n) { IntArray(rowCount + 1) }
    Layout(
        content = {
            for (cell in flat) {
                val header = cell.kind == NodeKind.TableHeader
                Box(Modifier.padding(horizontal = 10.dp, vertical = 6.5.dp)) {
                    BlockList(cell.children, env, BlockCtx(weight = if (header) 600 else 400))
                }
            }
        },
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, p.border)
            .drawBehind {
                val line = 1.dp.toPx()
                slots.forEachIndexed { i, s ->
                    val l = xs[s.col].toFloat()
                    val t = ys[s.row].toFloat()
                    val r = xs[s.col + s.colspan].toFloat()
                    val b = ys[s.row + s.rowspan].toFloat()
                    if (flat[i].kind == NodeKind.TableHeader) drawRect(p.bgSubtle, Offset(l, t), Size(r - l, b - t))
                    if (s.col + s.colspan < cols) drawRect(p.border, Offset(r - line, t), Size(line, b - t))
                    if (s.row + s.rowspan < rowCount) drawRect(p.border, Offset(l, b - line), Size(r - l, line))
                }
            },
    ) { measurables, constraints ->
        val total = constraints.maxWidth
        if (cols == 0 || total == Constraints.Infinity) return@Layout layout(0, 0) {}
        for (c in 0..cols) xs[c] = total * c / cols
        val placeables = measurables.mapIndexed { i, m ->
            val s = slots[i]
            m.measure(Constraints.fixedWidth(xs[s.col + s.colspan] - xs[s.col]))
        }
        val heights = TableGrid.rowHeights(slots, placeables.map { it.height }, rowCount)
        ys[0] = 0
        for (r in 0 until rowCount) ys[r + 1] = ys[r] + heights[r]
        layout(total, ys[rowCount]) {
            placeables.forEachIndexed { i, pl -> pl.place(xs[slots[i].col], ys[slots[i].row]) }
        }
    }
}

@Composable
private fun ImageBlock(n: ContentNode, env: PageEnv) {
    val p = env.palette
    val alt = n.str("alt") ?: ""
    val media = env.media
    if (media == null) {
        // The look scenes have no session to fetch with: the alt text on a placeholder.
        Row(Modifier.height(27.2.dp), verticalAlignment = Alignment.CenterVertically) {
            LIcon(Ic.image, 16.dp, p.textMuted)
            Spacer(Modifier.width(6.dp))
            WText(alt.ifEmpty { "Image" }, env.body, p.textMuted, lineHeight = 1.7f)
        }
        return
    }
    // The picture is fetched with the session (the core's authenticated file call), decoded off the main thread, cached.
    val src = n.str("src") ?: ""
    val aw = n.num("width")
    val ah = n.num("height")
    var image by remember(src) { mutableStateOf(media.peek(src)) }
    var failed by remember(src) { mutableStateOf(false) }
    LaunchedEffect(src) {
        if (image == null) {
            val r = media.load(src)
            if (r != null) image = r else failed = true
        }
    }
    val shape = RoundedCornerShape(8.dp)
    // Where the picture is drawn, for a tap beside it on the tablet canvas (ImageBeside.kt).
    val spots = LocalPictureSpots.current
    val spot = remember { PictureSpot() }
    spot.node = n
    androidx.compose.runtime.DisposableEffect(spots) {
        spots?.spots?.add(spot)
        onDispose { spots?.spots?.remove(spot) }
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val avail = maxWidth.value
        val img = image
        if (img != null) {
            val (w, h) = MediaSizing.imageSize(aw, ah, img.naturalW, img.naturalH, avail)
            val bitmap = remember(img) { img.bitmap.asImageBitmap() }
            val at = if (spots != null) Modifier.onGloballyPositioned { spot.coords = it } else Modifier
            Image(bitmap, alt, Modifier.size(w.dp, h.dp).clip(shape).then(at), contentScale = ContentScale.FillBounds)
        } else {
            val (w, h) = MediaSizing.placeholderSize(aw, ah, avail)
            Column(
                Modifier.size(w.dp, h.dp).background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(horizontal = 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                LIcon(Ic.image, 22.dp, p.textMuted)
                if (failed) {
                    Spacer(Modifier.height(6.dp))
                    WText(alt.ifEmpty { "Image can’t be shown" }, 13f, p.textMuted, lineHeight = 1.3f)
                }
            }
        }
    }
}

@Composable
private fun FileCard(n: ContentNode, env: PageEnv) {
    val p = env.palette
    val shape = RoundedCornerShape(8.dp)
    val size = n.num("size")?.let { MediaSizing.sizeText(it) } ?: ""
    val actions = LocalPageActions.current
    val open = if (env.media != null) Modifier.tappable { actions.openMedia(n.str("url") ?: "", n.str("name") ?: "file", n.str("mime") ?: "") } else Modifier
    Row(
        Modifier.widthIn(max = 520.dp).fillMaxWidth().height(52.dp).background(p.bg, shape).border(1.dp, p.border, shape).then(open).padding(horizontal = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(34.dp).background(p.accentSoft, RoundedCornerShape(7.dp)), contentAlignment = Alignment.Center) {
            LIcon(Ic.fileText, 18.dp, p.accent)
        }
        Spacer(Modifier.width(10.dp))
        WText(n.str("name") ?: "File", env.body, p.text, Modifier.weight(1f), weight = 500, lineHeight = 1.3f)
        WText(size, 12f, p.textMuted, lineHeight = 1.3f)
        Spacer(Modifier.width(8.dp))
        LIcon(Ic.download, 16.dp, p.text2)
        Spacer(Modifier.width(6.dp))
    }
}

// Task lines ---------------------------------------------------------------------------------------------------------

internal fun priorityColor(p: Palette, priority: Int): Color = when (priority) {
    1 -> p.p1
    2 -> p.p2
    3 -> p.p3
    else -> p.textMuted
}

internal fun toneColor(p: Palette, tone: DueTone): Color = when (tone) {
    DueTone.Overdue -> p.danger
    DueTone.Today -> p.success
    DueTone.Soon -> p.warn
    DueTone.Later -> p.text2
}

/** A task's circle (`.task-check`): the ring in the priority colour with a 10 % fill; done: filled with a white check. */
@Composable
fun TaskCircle(priority: Int, done: Boolean, p: Palette, size: Dp = 18.dp, modifier: Modifier = Modifier) {
    val ring = priorityColor(p, priority)
    Box(
        modifier.size(size).drawBehind {
            val sw = 1.6.dp.toPx()
            val c = Offset(this.size.width / 2, this.size.height / 2)
            val r = this.size.width / 2
            if (done) {
                drawCircle(if (priority < 4) ring else p.textMuted, r, c)
            } else {
                if (priority < 4) drawCircle(ring.copy(alpha = 0.10f), r - sw / 2, c)
                drawCircle(ring, r - sw / 2, c, style = Stroke(sw))
            }
        },
        contentAlignment = Alignment.Center,
    ) {
        if (done) LIcon(Ic.check, size * 0.6f, Color.White)
    }
}

@Composable
private fun Chip(p: Palette, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Row(
        modifier.height(22.dp).background(p.bgHover, RoundedCornerShape(6.dp)).padding(horizontal = 6.5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) { content() }
}

@Composable
private fun TaskLine(n: ContentNode, env: PageEnv, ctx: BlockCtx) {
    val p = env.palette
    val id = n.str("taskId") ?: ""
    val task = env.tasks[id]
    if (env.hideDone && HiddenTasks.hides(n) { env.tasks[it]?.done }) return
    Column {
        if (task == null) {
            MissingTask(env)
            return@Column
        }
        val done = task.done
        val priority = task.priority.toInt()
        val cut = id in env.cut
        val picked = id in env.picked
        Box {
            if (n.children.isNotEmpty()) {
                LIcon(Ic.chevronDown, 14.dp, p.textMuted, Modifier.offset(x = (-20).dp, y = 10.dp))
            }
            // Task model marks: picked for the note's bar (accent wash, 3 dp bar), cut (45 %, dashed outline) until pasted.
            val marks = Modifier
                .then(if (env.pageId != null) with(TaskLinePress) { Modifier.marksTaskLine(id) } else Modifier)
                .drawBehind {
                    if (picked) {
                        drawRoundRect(p.accentSoft, Offset(-4.dp.toPx(), 1.dp.toPx()), Size(size.width + 4.dp.toPx(), size.height - 2.dp.toPx()), CornerRadius(6.dp.toPx()))
                        drawRect(p.accent, Offset(-4.dp.toPx(), 1.dp.toPx()), Size(3.dp.toPx(), size.height - 2.dp.toPx()))
                    }
                    if (cut) {
                        drawRoundRect(
                            p.textMuted, Offset(-4.dp.toPx(), 1.dp.toPx()), Size(size.width + 4.dp.toPx(), size.height - 2.dp.toPx()), CornerRadius(6.dp.toPx()),
                            style = Stroke(1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 3.dp.toPx()))),
                        )
                    }
                }
                .alpha(if (cut) 0.45f else 1f)
            // Select mode: the hand over the whole line (a mouse), showing it can be picked; the line is read-only. An unpicked line under
            // the pointer gets the hover wash (`--bg-hover`, where the picked wash goes; no change to the line's size or padding).
            val hoverSource = remember(id) { androidx.compose.foundation.interaction.MutableInteractionSource() }
            val hovered by hoverSource.collectIsHoveredAsState()
            val hover = if (env.selecting) {
                Modifier.hoverable(hoverSource)
                    .drawBehind {
                        if (hovered && !picked) drawRoundRect(p.bgHover, Offset(-4.dp.toPx(), 1.dp.toPx()), Size(size.width + 4.dp.toPx(), size.height - 2.dp.toPx()), CornerRadius(6.dp.toPx()))
                    }
                    .pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand, overrideDescendants = true)
            } else Modifier
            // A box too narrow for every chip (Mac audit 85): Add subtask goes first, then the "Add checklist" word (its icon stays),
            // so the open and ⋯ chips stay inside the box.
            val density = androidx.compose.ui.platform.LocalDensity.current.density
            var lineW by remember(id) { mutableStateOf(Float.MAX_VALUE) }
            val dueWords = Due.words(task.dueDate, task.dueTime, env.today)
            val canSubtask = env.pageId != null && task.parentId == null && !task.locked && !env.phone
            var meta = 0f
            if ((task.checklistTotal?.toInt() ?: 0) > 0) meta += 44f + 4f
            if (!env.phone || priority < 4) meta += 26f + 4f
            meta += (if (dueWords == null) 26f else 30f + dueWords.length * 6.5f) + 4f
            if (!env.phone) meta += 20f + 4f + 96f + 4f else meta += 25f + 4f
            // The tag pills after the assignee (tablets; the web hides them on a phone).
            val lineTags = if (env.phone) null else remember(task.tagIds, env.tags) { LineTagRules.of(task.tagIds, env.tags) }.takeIf { it.shown.isNotEmpty() }
            if (lineTags != null) meta += LineTagRules.width(lineTags) + 4f
            meta += 24f + 4f
            if (env.pageId != null) meta += 24f + (if (canSubtask) 28f else 0f)
            val dropSubtask = canSubtask && 34f + meta > lineW - 6f
            if (dropSubtask) meta -= 28f
            val compactChecklist = !env.phone && 34f + meta > lineW - 6f
            // A press on the line (not the circle or the chips) notes the title's character under it, or its end when right of the
            // text (not consumed: the box still takes the tap), so the editor that tap opens puts the title's caret there on the first
            // tap (TitlePress, BoxEditor). Anywhere else, or in select mode, a pending press is dropped.
            val titleLayout = remember(id) { arrayOfNulls<TextLayoutResult>(1) }
            val titleX = remember(id) { floatArrayOf(-1f, Float.MAX_VALUE) } // the title's left, the chips' left (in the line)
            Row(
                Modifier.fillMaxWidth().height(34.dp).then(marks).then(hover).testTag("task:$id")
                    .onSizeChanged { lineW = it.width / density }
                    .pointerInput(id, env.selecting) {
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            val l = titleLayout[0]
                            val x = down.position.x
                            if (env.selecting || l == null || titleX[0] < 0f || x < titleX[0] - 8.dp.toPx() || x >= titleX[1]) TitlePress.clear()
                            else TitlePress.press(id, l.getOffsetForPosition(Offset((x - titleX[0]).coerceAtLeast(0f), l.size.height / 2f)))
                        }
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // The circle ticks the task (the web's TaskRef checkbox); the box does not start editing.
                val actions = LocalPageActions.current
                if (env.selecting && env.pageId != null) {
                    // Selection mode (the Task menu's "Select tasks"): the round tick stays as it is (no select box) and has no tap of
                    // its own: a tap anywhere on the line picks it (Shift+click: a range) and never starts editing (PageScreen.kt
                    // BoxView); a picked line shows the accent wash.
                    TaskCircle(priority, done, p, 18.dp, Modifier.testTag("task-select-$id"))
                } else {
                    // The hand over it (a mouse): a button, ticked on the click (`tappable` fires on release, not on the press).
                    TaskCircle(
                        priority, done, p, 18.dp,
                        Modifier.testTag("task-circle-$id").semantics { stateDescription = if (done) "done" else "open" }.pointerHoverIcon(androidx.compose.ui.input.pointer.PointerIcon.Hand).tappable { actions.toggleTask(id) },
                    )
                }
                Spacer(Modifier.width(8.dp))
                val found = findMarked(AnnotatedString(task.title))
                Text(
                    text = found.text,
                    modifier = Modifier.onGloballyPositioned { titleX[0] = it.positionInParent().x }.weight(1f).then(found.modifier).testTag("task-title:$id"),
                    onTextLayout = { l -> titleLayout[0] = l; found.onLayout(l) },
                    color = if (done) p.textMuted else p.text,
                    style = WebType.style(env.body, 400, 1.7f).copy(textDecoration = if (done) TextDecoration.LineThrough else null),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.width(6.dp))
                Row(Modifier.onGloballyPositioned { titleX[1] = it.positionInParent().x }, horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    val total = task.checklistTotal?.toInt() ?: 0
                    if (total > 0) {
                        val d = task.checklistDone?.toInt() ?: 0
                        val complete = d >= total
                        Chip(p) {
                            LIcon(Ic.squareCheck, 12.dp, if (complete) p.success else p.text2)
                            WText("$d/$total", 11.5f, if (complete) p.success else p.text2, weight = 500, lineHeight = 1f)
                        }
                    }
                    if (!env.phone || priority < 4) {
                        Chip(p, Modifier.width(26.dp)) {
                            if (priority < 4) LIcon(Ic.flagFilled, 13.dp, priorityColor(p, priority)) else LIcon(Ic.flag, 13.dp, p.text2)
                        }
                    }
                    val dueText = Due.words(task.dueDate, task.dueTime, env.today)
                    Chip(p) {
                        val tone = if (dueText == null) p.text2 else toneColor(p, Due.tone(task.dueDate, env.today))
                        LIcon(Ic.calendarDays, 13.dp, tone)
                        if (dueText != null) WText(dueText, 11.5f, tone, weight = 500, lineHeight = 1f)
                    }
                    if (!env.phone) {
                        val assignee = env.assignees[task.id] ?: AssigneeState.Unassigned
                        if (assignee is AssigneeState.Named) {
                            val c = parseHex(assignee.user.color)
                            val label = androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.taskRow_assignedTo, assignee.user.name)
                            Box(Modifier.size(20.dp).background(c, CircleShape).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
                                WText(initialsOf(assignee.user.name), 8.4f, initialsColor(c), weight = 600, lineHeight = 1f)
                            }
                        } else if (assignee == AssigneeState.SomeoneElse) {
                            com.notivelo.app.ui.UnnamedAvatar(p, 20.dp)
                        } else {
                            Box(Modifier.size(20.dp).drawBehind {
                                val sw = 1.5.dp.toPx()
                                drawCircle(
                                    p.borderStrong, size.width / 2 - sw / 2, Offset(size.width / 2, size.height / 2),
                                    style = Stroke(sw, pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 2.dp.toPx()))),
                                )
                            })
                        }
                        if (lineTags != null) TaskLineTagPills(task, lineTags, env, actions, canChange = env.pageId != null && !env.selecting && !task.locked)
                        if (compactChecklist) {
                            Box(Modifier.size(25.dp, 22.dp), contentAlignment = Alignment.Center) { LIcon(Ic.listPlus, 13.dp, p.text2) }
                        } else {
                            Row(Modifier.height(22.dp), verticalAlignment = Alignment.CenterVertically) {
                                LIcon(Ic.listPlus, 13.dp, p.text2, Modifier.padding(start = 4.dp))
                                Spacer(Modifier.width(4.dp))
                                WText("Add checklist", 11.5f, p.text2, weight = 500, lineHeight = 1f)
                            }
                        }
                    } else {
                        Box(Modifier.size(25.dp, 22.dp), contentAlignment = Alignment.Center) { LIcon(Ic.listPlus, 13.dp, p.text2) }
                    }
                    Box(Modifier.size(24.dp, 22.dp), contentAlignment = Alignment.Center) { LIcon(Ic.maximize2, 13.dp, p.text2) }
                    if (env.pageId != null) {
                        // "Add subtask" (top-level tasks) and the line menu (the web's TaskRef: list-tree, ellipsis).
                        // Select mode: neither takes a tap (the line's tap picks it).
                        // Phones leave it out (the task panel has Subtasks; the web hides it below 760 px).
                        if (canSubtask && !dropSubtask) {
                            Box(Modifier.size(24.dp, 22.dp).testTag("task-add-subtask-$id").then(if (env.selecting) Modifier else Modifier.tappable { actions.taskModel.addSubtask(id) }), contentAlignment = Alignment.Center) {
                                LIcon(Ic.listTree, 13.dp, p.text2)
                            }
                        }
                        var menu by remember { mutableStateOf(false) }
                        Box {
                            Box(Modifier.size(24.dp, 22.dp).testTag("task-line-menu-$id").then(if (env.selecting) Modifier else Modifier.tappable { menu = true }), contentAlignment = Alignment.Center) {
                                LIcon(Ic.ellipsis, 13.dp, p.text2)
                            }
                            TaskLineMenu(task, env, actions, menu) { menu = false }
                        }
                    }
                }
            }
        }
        if (n.children.isNotEmpty()) {
            val guide = p.border
            BlockList(
                n.children, env, ctx,
                Modifier
                    .drawBehind {
                        val x = 15.dp.toPx()
                        drawLine(
                            guide, Offset(x, -4.dp.toPx()), Offset(x, size.height + 4.dp.toPx()), strokeWidth = 2.dp.toPx(),
                            pathEffect = if (done) PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 3.dp.toPx())) else null,
                        )
                    }
                    .padding(start = 20.dp),
            )
        }
    }
}

@Composable
private fun MissingTask(env: PageEnv) {
    val p = env.palette
    if (env.phone) {
        Column(Modifier.padding(top = 6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                LIcon(Ic.fileXCorner, 15.dp, p.textMuted, Modifier.padding(start = 4.dp))
                Spacer(Modifier.width(8.dp))
                WText("This task was deleted or is not visible to you.", 12.5f, p.textMuted, lineHeight = 1.3f, maxLines = 2)
            }
            WText("Remove from page", 13f, p.text2, Modifier.padding(start = 14.dp, top = 16.5.dp, bottom = 13.5.dp), weight = 500, lineHeight = 1.3f)
        }
    } else {
        Row(Modifier.height(40.dp), verticalAlignment = Alignment.CenterVertically) {
            LIcon(Ic.fileXCorner, 15.dp, p.textMuted)
            Spacer(Modifier.width(8.dp))
            WText("This task was deleted or is not visible to you.", 12.5f, p.textMuted, lineHeight = 1.3f)
            Spacer(Modifier.width(18.dp))
            WText("Remove from page", 13f, p.text2, weight = 500, lineHeight = 1.3f)
        }
    }
}
