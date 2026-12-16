package com.notivelo.app.edit

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.PagePalettes
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.core.ViewActive
import com.notivelo.core.ViewMarkKind
import kotlin.math.max
import kotlin.math.min

/** A button of the floating bar: [id] names it ("|" is a separator), [width] is its size in dp. */
class BarItem(val id: String, val width: Float) {
    val separator get() = id == "|"
}

/** Where the bar goes (px in the text view) and whether it hangs below the selection. */
class BarPlace(val x: Int, val y: Int, val below: Boolean)

/** The bar as the view hands it to the host: its place and the active state its buttons show. */
class BarSpec(val place: BarPlace, val active: ViewActive, val widthDp: Float)

/**
 * The floating formatting toolbar over a text selection on phones (LOOK.md 4.6, `FormattingMenu`): Heading 1-3, Quote | Bold,
 * Italic, Underline, Strikethrough, Code, Link, Text colour, Highlight | Task, Comment (the comment starts a thread on the
 * selection, ui/page/Comments.kt). The layout, the active state, the commands and the place are pure, for the tests.
 */
object FloatingBar {
    const val PAD = 3f
    const val BUTTON = 30f
    private const val SEP = 7f
    private const val TASK = 64f
    private const val COMMENT = 92f

    val items: List<BarItem> = listOf(
        BarItem("h1", BUTTON), BarItem("h2", BUTTON), BarItem("h3", BUTTON), BarItem("quote", BUTTON), BarItem("|", SEP),
        BarItem("bold", BUTTON), BarItem("italic", BUTTON), BarItem("underline", BUTTON), BarItem("strike", BUTTON),
        BarItem("code", BUTTON), BarItem("link", BUTTON), BarItem("color", BUTTON), BarItem("highlight", BUTTON), BarItem("|", SEP),
        BarItem("task", TASK), BarItem("comment", COMMENT),
    )

    /** The rows the buttons wrap into within [maxWidth] dp; a separator never starts or ends a row. */
    fun rows(maxWidth: Float): List<List<BarItem>> {
        val rows = mutableListOf<MutableList<BarItem>>()
        var cur = mutableListOf<BarItem>()
        var x = PAD
        for (it in items) {
            if (cur.isNotEmpty() && x + it.width + PAD > maxWidth) {
                rows += cur
                cur = mutableListOf()
                x = PAD
            }
            if (it.separator && cur.isEmpty()) continue
            cur += it
            x += it.width + 1f
        }
        if (cur.isNotEmpty()) rows += cur
        for (r in rows) while (r.lastOrNull()?.separator == true) r.removeAt(r.size - 1)
        return rows
    }

    /** The bar's width and height in dp for [rows] (a single row is as wide as its buttons; wrapped, as wide as allowed). */
    fun size(rows: List<List<BarItem>>, maxWidth: Float): Pair<Float, Float> {
        var right = 0f
        for (r in rows) right = max(right, PAD + r.sumOf { (it.width + 1f).toDouble() }.toFloat() + 2f)
        val w = if (rows.size > 1) maxWidth else min(maxWidth, right)
        return w to (rows.size * (BUTTON + 1f) + 5f)
    }

    /** Is button [id] on for [a]: the marks, the heading level, the quote. */
    fun isActive(id: String, a: ViewActive): Boolean = when (id) {
        "h1" -> a.block == "heading" && a.headingLevel.toInt() == 1
        "h2" -> a.block == "heading" && a.headingLevel.toInt() == 2
        "h3" -> a.block == "heading" && a.headingLevel.toInt() == 3
        "quote" -> a.inQuote
        "bold" -> hasMark(a, ViewMarkKind.BOLD)
        "italic" -> hasMark(a, ViewMarkKind.ITALIC)
        "underline" -> hasMark(a, ViewMarkKind.UNDERLINE)
        "strike" -> hasMark(a, ViewMarkKind.STRIKE)
        "code" -> hasMark(a, ViewMarkKind.CODE)
        "link" -> hasMark(a, ViewMarkKind.LINK)
        "color" -> hasMark(a, ViewMarkKind.TEXT_COLOR)
        "highlight" -> hasMark(a, ViewMarkKind.HIGHLIGHT)
        else -> false
    }

    fun hasMark(a: ViewActive, kind: ViewMarkKind): Boolean = a.marks.any { it.kind == kind }

    /** The value of a mark ("red" for a text colour), if it is on. */
    fun markValue(a: ViewActive, kind: ViewMarkKind): String? = a.marks.firstOrNull { it.kind == kind }?.value

    /** The engine command a button runs (name, JSON arguments); null for the buttons that open something (link, colours). */
    fun command(id: String): Pair<String, String>? = when (id) {
        "h1" -> "toggleHeading" to """{"level":1}"""
        "h2" -> "toggleHeading" to """{"level":2}"""
        "h3" -> "toggleHeading" to """{"level":3}"""
        "quote" -> "toggleQuote" to "{}"
        "bold" -> mark("bold")
        "italic" -> mark("italic")
        "underline" -> mark("underline")
        "strike" -> mark("strike")
        "code" -> mark("code")
        "task" -> "convertToTask" to "{}"
        else -> null
    }

    private fun mark(m: String) = "toggleMark" to """{"mark":"$m"}"""

    /** A colour picked in a palette: its command ([name] null is "Default": the colour comes off). */
    fun colorCommand(highlight: Boolean, name: String?): Pair<String, String> = when {
        highlight && name == null -> "unsetHighlight" to "{}"
        highlight -> "setHighlight" to """{"color":"$name"}"""
        name == null -> "unsetColor" to "{}"
        else -> "setColor" to """{"color":"$name"}"""
    }

    /**
     * Over the selection (px in the view; [viewLeft] and [viewTop] are the view's place on screen): centred on it, [gap] above,
     * kept [margin] inside the screen; below the selection ([belowGap] under it, clear of the handles) when it would go above [topLimit].
     */
    fun place(
        selLeft: Float, selTop: Float, selRight: Float, selBottom: Float, barW: Float, barH: Float,
        viewLeft: Float, viewTop: Float, screenW: Float, topLimit: Float, gap: Float, margin: Float, belowGap: Float,
    ): BarPlace {
        val lo = margin - viewLeft
        val hi = screenW - margin - barW - viewLeft
        val x = ((selLeft + selRight) / 2f - barW / 2f).coerceIn(lo, max(lo, hi))
        val above = selTop - gap - barH
        return if (viewTop + above < topLimit) BarPlace(x.toInt(), (selBottom + belowGap).toInt(), true)
        else BarPlace(x.toInt(), above.toInt(), false)
    }
}

/** The text colour and highlight names of the palette menus, in order (src/styles/colors.css); "Default" comes first. */
val FormatColors = listOf("gray", "red", "orange", "yellow", "green", "blue", "purple", "pink")

/** One 30 x 30 button (or [word]: icon and a word) of a formatting bar: `--text-2`, accent on accent-soft when [on]. */
@Composable
fun BarButton(icon: Int, label: String?, on: Boolean, p: Palette, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val color = if (on) p.accent else p.text2
    Row(
        modifier
            .height(FloatingBar.BUTTON.dp)
            .then(if (label == null) Modifier.width(FloatingBar.BUTTON.dp) else Modifier)
            .background(if (on) p.accentSoft else Color.Transparent, RoundedCornerShape(6.dp))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClick)
            .then(if (label != null) Modifier.padding(horizontal = 8.dp) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        LIcon(icon, 16.dp, color)
        if (label != null) {
            Spacer(Modifier.width(4.dp))
            WText(label, 13f, color, weight = 500, lineHeight = 1.3f)
        }
    }
}

/**
 * The colour menu (LOOK.md 4.1 `.tb-pop`): a label and a 3 x 3 grid of 32 x 32 tiles, "Default" first; text colours show an "A"
 * in the colour, highlights are filled; [selected] (null: Default) has the accent ring.
 */
@Composable
fun ColorMenu(highlight: Boolean, selected: String?, p: Palette, onPick: (String?) -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(10.dp)
    Column(
        modifier
            .shadow(12.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .padding(4.dp),
    ) {
        WText(if (highlight) "Highlight" else "Text colour", 12f, p.textMuted, Modifier.padding(start = 4.dp, end = 4.dp, top = 2.dp, bottom = 6.dp), weight = 500)
        val names: List<String?> = listOf<String?>(null) + FormatColors
        for (row in names.chunked(3)) {
            Row(Modifier.padding(bottom = 4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for (name in row) {
                    val tile = RoundedCornerShape(7.dp)
                    val on = name == selected
                    Box(
                        Modifier
                            .size(32.dp)
                            .background(if (highlight && name != null) PagePalettes.highlight(p, name) else p.bgElevated, tile)
                            .border(if (on) 2.dp else 1.dp, if (on) p.accent else p.border, tile)
                            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { onPick(name) },
                        contentAlignment = Alignment.Center,
                    ) {
                        when {
                            highlight && name == null -> Box(Modifier.size(width = 18.dp, height = 2.dp).rotate(-35f).background(p.textMuted))
                            highlight -> {}
                            else -> WText("A", 15f, (name?.let { PagePalettes.textColor(p, it) }) ?: p.text, weight = 600, lineHeight = 1.2f)
                        }
                    }
                }
            }
        }
    }
}

/**
 * The floating bar's card (padding 3, gap 1, `--bg-elevated`, 1 pt border, radius 10, `--shadow-lg`) and, below it, the colour menu
 * when Text colour or Highlight is open. [onRun] runs an engine command, [onLink] opens the link editor.
 */
@Composable
fun FloatingBarCard(active: ViewActive, rows: List<List<BarItem>>, widthDp: Float, p: Palette, onRun: (String, String) -> Unit, onLink: () -> Unit, modifier: Modifier = Modifier, onComment: () -> Unit = {}) {
    var open by remember { mutableStateOf<String?>(null) }
    val shape = RoundedCornerShape(10.dp)
    Column(modifier.width(widthDp.dp)) {
        Column(
            Modifier
                .width(widthDp.dp)
                .shadow(12.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                .background(p.bgElevated, shape)
                .border(1.dp, p.border, shape)
                .padding(FloatingBar.PAD.dp),
            verticalArrangement = Arrangement.spacedBy(1.dp),
        ) {
            for (row in rows) {
                Row(horizontalArrangement = Arrangement.spacedBy(1.dp), verticalAlignment = Alignment.CenterVertically) {
                    for (item in row) {
                        if (item.separator) {
                            Box(Modifier.padding(horizontal = 3.dp).width(1.dp).height(18.dp).background(p.border))
                            continue
                        }
                        val on = FloatingBar.isActive(item.id, active)
                        BarButton(barIcon(item.id), when (item.id) { "task" -> "Task"; "comment" -> "Comment"; else -> null }, on, p) {
                            when (item.id) {
                                "link" -> { open = null; onLink() }
                                "comment" -> { open = null; onComment() }
                                "color", "highlight" -> open = if (open == item.id) null else item.id
                                else -> { open = null; FloatingBar.command(item.id)?.let { (n, a) -> onRun(n, a) } }
                            }
                        }
                    }
                }
            }
        }
        val menu = open
        if (menu != null) {
            val hl = menu == "highlight"
            val sel = FloatingBar.markValue(active, if (hl) ViewMarkKind.HIGHLIGHT else ViewMarkKind.TEXT_COLOR)
            Spacer(Modifier.height(6.dp))
            ColorMenu(hl, sel, p, { name ->
                FloatingBar.colorCommand(hl, name).let { (n, a) -> onRun(n, a) }
                open = null
            })
        }
    }
}

private fun barIcon(id: String): Int = when (id) {
    "h1" -> Ic.heading1
    "h2" -> Ic.heading2
    "h3" -> Ic.heading3
    "quote" -> Ic.quote
    "bold" -> Ic.letterB
    "italic" -> Ic.italic
    "underline" -> Ic.underline
    "strike" -> Ic.strikethrough
    "code" -> Ic.codeXml
    "link" -> Ic.link2
    "color" -> Ic.baseline
    "highlight" -> Ic.highlighter
    "comment" -> Ic.messageSquare
    else -> Ic.circleCheck
}
