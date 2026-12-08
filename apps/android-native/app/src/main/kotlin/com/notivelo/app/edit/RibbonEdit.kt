package com.notivelo.app.edit

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.material3.Text
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.PagePalettes
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tablet.RibbonMetrics
import com.notivelo.app.ui.tappable
import com.notivelo.core.CodeLanguage
import com.notivelo.core.TableState
import com.notivelo.core.ViewActive
import com.notivelo.core.ViewMarkKind

/** One row of the block type menu: [id], the words, the engine command and its arguments, the shortcut hint. */
class BlockChoice(val id: String, val label: String, val command: String, val args: String, val shortcut: String)

/**
 * The note ribbon's editing groups (LOOK.md 4.1; Toolbar.tsx `Ribbon`, Apple's `NoteRibbon`): Text (block type menu, Bold,
 * Italic, Underline, Strikethrough, Text colour, Highlight, Clear formatting) | Lists (Bulleted, Numbered, Decrease and Increase
 * indent, the Task split button) | Insert (Table, Image, File, Link, Link to page, Divider). The rules are pure, for the tests.
 */
object RibbonEdit {
    val blocks: List<BlockChoice> = listOf(
        BlockChoice("paragraph", "Normal", "setParagraph", "{}", "Ctrl+Alt+0"),
        BlockChoice("h1", "Heading 1", "setHeading", """{"level":1}""", "Ctrl+Alt+1"),
        BlockChoice("h2", "Heading 2", "setHeading", """{"level":2}""", "Ctrl+Alt+2"),
        BlockChoice("h3", "Heading 3", "setHeading", """{"level":3}""", "Ctrl+Alt+3"),
        BlockChoice("quote", "Quote", "toggleQuote", "{}", "Ctrl+Shift+B"),
        BlockChoice("code", "Code", "toggleCodeBlock", "{}", "Ctrl+Alt+C"),
    )

    /** The block type the selection is in, as the menu names it (a quote wins over its paragraph; nothing edited: Normal). */
    fun blockId(a: ViewActive?): String = when {
        a == null -> "paragraph"
        a.inCode || a.block == "codeBlock" -> "code"
        a.block == "heading" && a.headingLevel.toInt() in 1..3 -> "h${a.headingLevel}"
        a.inQuote -> "quote"
        else -> "paragraph"
    }

    fun blockLabel(a: ViewActive?): String = blocks.first { it.id == blockId(a) }.label

    /**
     * The command a block type pick runs: picking the type the block already has is a no-op, except Quote and Code (toggles: a
     * second pick takes the quote or the code block off, as the web's menu does).
     */
    fun blockCommand(pick: String, a: ViewActive?): Pair<String, String>? {
        val c = blocks.firstOrNull { it.id == pick } ?: return null
        if (pick == blockId(a) && pick != "quote" && pick != "code") return null
        return c.command to c.args
    }

    /** Bulleted, Numbered and Plain checkbox are pressed when the innermost list is theirs. */
    fun listPressed(id: String, a: ViewActive?): Boolean = when (id) {
        "bullet" -> a?.list == "bulletList"
        "ordered" -> a?.list == "orderedList"
        "checklist" -> a?.list == "taskList"
        else -> false
    }

    /** Bold, Italic, Underline, Strikethrough pressed by the marks at the selection. */
    fun markPressed(mark: String, a: ViewActive?): Boolean = a != null && FloatingBar.isActive(mark, a)
}

/** A ribbon button (`.bm-btn.rb-btn`): icon, optional caret; pressed = accent on accent-soft; disabled 0.4; [bar] a 3 dp colour bar under the icon. */
@Composable
fun EdRibbonButton(
    icon: Int,
    m: RibbonMetrics,
    enabled: Boolean,
    pressed: Boolean,
    caret: Boolean,
    bar: Color?,
    tag: String,
    onClick: () -> Unit,
) {
    val p = pal()
    val color = if (pressed) p.accent else p.text2
    Row(
        Modifier
            .height(m.height)
            .defaultMinSize(minWidth = m.minWidth)
            .alpha(if (enabled) 1f else 0.4f)
            .background(if (pressed) p.accentSoft else Color.Transparent, RoundedCornerShape(6.dp))
            .then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = m.pad)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        if (bar != null) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                LIcon(icon, 16.dp, color)
                Box(Modifier.padding(top = 1.dp).width(16.dp).height(3.dp).background(bar, RoundedCornerShape(1.dp)))
            }
        } else {
            LIcon(icon, m.icon, color)
        }
        if (caret) {
            Spacer(Modifier.width(2.dp))
            LIcon(Ic.chevronDown, 12.dp, color, Modifier.alpha(0.7f))
        }
    }
}

@Composable
fun EdRibbonSeparator(m: RibbonMetrics) {
    Box(Modifier.padding(horizontal = m.sepMargin).width(1.dp).height(22.dp).background(pal().border))
}

/** A popup 6 dp under its ribbon button (start-aligned); it does not take focus, so the edited box keeps the keyboard. */
@Composable
fun RibbonPopup(m: RibbonMetrics, onDismiss: () -> Unit, content: @Composable () -> Unit) {
    val dy = with(LocalDensity.current) { (m.height + 6.dp).roundToPx() }
    Popup(offset = IntOffset(0, dy), onDismissRequest = onDismiss, properties = PopupProperties(focusable = false), content = content)
}

/** A ribbon dropdown (`.tb-pop`) of [width]: padding 4, `--bg-elevated`, 1 dp border, radius 10, `--shadow-lg`. */
@Composable
fun RibbonPop(m: RibbonMetrics, width: Dp, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val p = pal()
    RibbonPopup(m, onDismiss) {
        val shape = RoundedCornerShape(10.dp)
        Column(
            Modifier
                .width(width)
                .shadow(12.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                .background(p.bgElevated, shape)
                .border(1.dp, p.border, shape)
                .padding(4.dp),
            content = content,
        )
    }
}

/** A menu row (LOOK.md 4.9): 32 high, padding 0 10, radius 6, gap 10; icon column 18 wide (icons 15 muted); trailing hint 12 muted. */
@Composable
fun RibbonMenuItem(title: String, icon: Int?, p: Palette, hint: String? = null, current: Boolean = false, enabled: Boolean = true, tag: String = "", onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .height(32.dp)
            .alpha(if (enabled) 1f else 0.4f)
            .background(if (current) p.bgHover else Color.Transparent, RoundedCornerShape(6.dp))
            .then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = 10.dp)
            .then(if (tag.isNotEmpty()) Modifier.testTag(tag) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (icon != null) Box(Modifier.width(18.dp), contentAlignment = Alignment.Center) { LIcon(icon, 15.dp, p.textMuted) }
        WText(title, 14f, p.text, Modifier.weight(1f, fill = false), lineHeight = 1.3f)
        Spacer(Modifier.weight(1f))
        if (hint != null) WText(hint, 12f, p.textMuted)
        if (current) LIcon(Ic.check, 14.dp, p.accent)
    }
}

/** The block type menu's rows, each in its own style (H1 18/700, H2 16/650, H3 14.5/600, Quote italic with a 3 dp bar, Code mono 13). */
@Composable
private fun BlockTypeMenu(m: RibbonMetrics, a: ViewActive?, onDismiss: () -> Unit) {
    val p = pal()
    val cur = RibbonEdit.blockId(a)
    RibbonPop(m, 248.dp, onDismiss) {
        for (b in RibbonEdit.blocks) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(if (b.id == cur) p.bgHover else Color.Transparent, RoundedCornerShape(6.dp))
                    .tappable {
                        onDismiss()
                        RibbonEdit.blockCommand(b.id, a)?.let { (n, args) -> EditorFocus.run(n, args) }
                    }
                    .padding(horizontal = 10.dp, vertical = 6.dp)
                    .testTag("rb-block-${b.id}"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (b.id == "quote") Box(Modifier.padding(end = 8.dp).width(3.dp).height(18.dp).background(p.border))
                val (size, weight) = when (b.id) {
                    "h1" -> 18f to 700
                    "h2" -> 16f to 650
                    "h3" -> 14.5f to 600
                    "code" -> 13f to 400
                    else -> 14f to 400
                }
                Text(
                    b.label,
                    color = p.text,
                    style = WebType.style(size, weight).copy(
                        fontStyle = if (b.id == "quote") FontStyle.Italic else FontStyle.Normal,
                        fontFamily = if (b.id == "code") FontFamily.Monospace else WebType.family,
                        fontWeight = FontWeight(weight),
                        fontSize = size.sp,
                    ),
                    maxLines = 1,
                )
                Spacer(Modifier.weight(1f).defaultMinSize(minWidth = 16.dp))
                WText(b.shortcut, 11.5f, p.textMuted)
            }
        }
    }
}

/**
 * Text · Lists · Insert of the note ribbon. [editing]: a box is being edited (else everything here is dimmed, "Click in a page
 * to format"); [active] the marks and block at its selection; [onMedia] opens the system picker (true: a file).
 */
@Composable
fun NoteEditGroups(
    m: RibbonMetrics,
    editing: Boolean,
    active: ViewActive?,
    taskMenu: (@Composable ColumnScope.(close: () -> Unit) -> Unit)? = null,
    onMedia: (Boolean) -> Unit,
) {
    NoteEditGroupsWith(m, editing, active, EditorFocus.table, EditorFocus.codeLanguage, EditorFocus.codeLanguages, onMedia, taskMenu)
}

/** [NoteEditGroups] with the table and code language given (the shots); then the contextual Table group and the code language button. */
@Composable
fun NoteEditGroupsWith(
    m: RibbonMetrics,
    editing: Boolean,
    active: ViewActive?,
    table: TableState?,
    codeLanguage: String?,
    languages: List<CodeLanguage>,
    onMedia: (Boolean) -> Unit,
    /** The note's Task menu (ui/page/TaskMenu.kt) under the Task arrow; it works without a box being edited. Null: the old two-item menu. */
    taskMenu: (@Composable ColumnScope.(close: () -> Unit) -> Unit)? = null,
) {
    val p = pal()
    var menu by remember { mutableStateOf<String?>(null) }
    val on = editing
    val a = if (on) active else null
    fun toggle(id: String) {
        menu = if (menu == id) null else id
    }
    // Text
    Box {
        Row(
            Modifier
                .width(m.block)
                .height(m.height)
                .alpha(if (on) 1f else 0.4f)
                .background(p.bg, RoundedCornerShape(6.dp))
                .border(1.dp, p.border, RoundedCornerShape(6.dp))
                .then(if (on) Modifier.tappable { toggle("block") } else Modifier)
                .padding(start = if (m.small) 6.dp else 10.dp, end = if (m.small) 4.dp else 6.dp)
                .testTag("rb-block"),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            WText(RibbonEdit.blockLabel(a), 13f, p.text, Modifier.weight(1f), weight = 500, lineHeight = 1.3f)
            LIcon(Ic.chevronDown, 14.dp, p.text)
        }
        if (on && menu == "block") BlockTypeMenu(m, a) { menu = null }
    }
    for ((mark, icon) in listOf("bold" to Ic.letterB, "italic" to Ic.italic, "underline" to Ic.underline, "strike" to Ic.strikethrough)) {
        EdRibbonButton(icon, m, on, RibbonEdit.markPressed(mark, a), false, null, "rb-$mark") {
            menu = null
            EditorFocus.run("toggleMark", """{"mark":"$mark"}""")
        }
    }
    for (hl in listOf(false, true)) {
        val id = if (hl) "highlight" else "color"
        val value = a?.let { FloatingBar.markValue(it, if (hl) ViewMarkKind.HIGHLIGHT else ViewMarkKind.TEXT_COLOR) }
        val has = a != null && FloatingBar.hasMark(a, if (hl) ViewMarkKind.HIGHLIGHT else ViewMarkKind.TEXT_COLOR)
        val barColor = when {
            hl && has -> PagePalettes.highlight(p, value)
            hl -> PagePalettes.highlight(p, "yellow")
            value != null -> PagePalettes.textColor(p, value) ?: p.text
            else -> p.text
        }
        Box {
            EdRibbonButton(if (hl) Ic.highlighter else Ic.baseline, m, on, false, false, barColor, "rb-$id") { toggle(id) }
            if (on && menu == id) {
                RibbonPopup(m, { menu = null }) {
                    ColorMenu(hl, value, p, { name ->
                        menu = null
                        FloatingBar.colorCommand(hl, name).let { (n, args) -> EditorFocus.run(n, args) }
                    })
                }
            }
        }
    }
    EdRibbonButton(Ic.removeFormatting, m, on, false, false, null, "rb-clear") {
        menu = null
        EditorFocus.run("clearFormatting")
    }
    EdRibbonSeparator(m)
    // Lists
    EdRibbonButton(Ic.list, m, on, RibbonEdit.listPressed("bullet", a), false, null, "rb-bullet") { menu = null; EditorFocus.run("toggleBulletList") }
    EdRibbonButton(Ic.listOrdered, m, on, RibbonEdit.listPressed("ordered", a), false, null, "rb-ordered") { menu = null; EditorFocus.run("toggleOrderedList") }
    EdRibbonButton(Ic.listIndentDecrease, m, on, false, false, null, "rb-outdent") { menu = null; EditorFocus.run("outdent") }
    EdRibbonButton(Ic.listIndentIncrease, m, on, false, false, null, "rb-indent") { menu = null; EditorFocus.run("indent") }
    Box {
        val arrow = on || taskMenu != null
        Row(Modifier.height(m.height), verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.height(m.height).alpha(if (on) 1f else 0.4f).then(if (on) Modifier.tappable { menu = null; EditorFocus.run("convertToTask") } else Modifier)
                    .padding(start = m.pad, end = 4.dp).testTag("rb-task"),
                contentAlignment = Alignment.Center,
            ) { LIcon(Ic.circleCheck, m.icon, p.text2) }
            Box(
                Modifier.height(m.height).width(18.dp).alpha(if (arrow) 1f else 0.4f)
                    .then(if (arrow) Modifier.tappable { toggle("task") } else Modifier).testTag("rb-task-menu"),
                contentAlignment = Alignment.Center,
            ) { LIcon(Ic.chevronDown, 14.dp, p.text2) }
        }
        if (taskMenu != null && menu == "task") {
            RibbonPop(m, 288.dp, { menu = null }) { taskMenu { menu = null } }
        } else if (on && menu == "task") {
            RibbonPop(m, 200.dp, { menu = null }) {
                RibbonMenuItem("Task", Ic.circleCheck, p, tag = "rb-task-task") { menu = null; EditorFocus.run("convertToTask") }
                RibbonMenuItem("Plain checkbox", Ic.listChecks, p, current = RibbonEdit.listPressed("checklist", a), tag = "rb-task-checklist") {
                    menu = null
                    EditorFocus.run("toggleChecklist")
                }
            }
        }
    }
    EdRibbonSeparator(m)
    // Insert
    if (!(on && table != null)) {
        EdRibbonButton(Ic.table, m, on, false, false, null, "rb-table-insert") {
            menu = null
            EditorFocus.run("insertTable", """{"rows":3,"cols":3,"header":true}""")
        }
    }
    EdRibbonButton(Ic.imagePlus, m, on, false, false, null, "rb-image") { menu = null; onMedia(false) }
    EdRibbonButton(Ic.paperclip, m, on, false, false, null, "rb-file") { menu = null; onMedia(true) }
    EdRibbonButton(Ic.link2, m, on, RibbonEdit.markPressed("link", a), false, null, "rb-link") { menu = null; EditorFocus.openLinkEditor() }
    EdRibbonButton(Ic.fileSymlink, m, on, false, false, null, "rb-page-link") { menu = null; EditorFocus.startPageLink() }
    EdRibbonButton(Ic.minus, m, on, false, false, null, "rb-divider") { menu = null; EditorFocus.insertDivider() }
    if (on && table != null) TableRibbonGroup(m, table) { id -> EditorFocus.run(id) }
    if (on && codeLanguage != null) CodeLanguageButton(m, codeLanguage, languages) { n, args -> EditorFocus.run(n, args) }
}
