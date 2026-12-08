package com.notivelo.app.edit

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tablet.RibbonMetrics
import com.notivelo.app.ui.tappable
import com.notivelo.core.CodeLanguage
import com.notivelo.core.TableState

/** The view asks for the code language menu: the block's language, the list, and where (px in the text view). */
class EmojiMenuRequest(val current: String, val x: Int, val y: Int)
class CodeMenuRequest(val current: String, val languages: List<CodeLanguage>, val x: Int, val y: Int)

/** One table command: [id] the engine command, the menu's words, the icon; [enabled] and [pressed] from the table's state. */
class TableTool(val id: String, val label: String, val icon: Int, val enabled: Boolean, val pressed: Boolean, val danger: Boolean)

/**
 * The table tools (LOOK.md 4.1 contextual Table group; Apple's `TableRibbonGroup` / `TableMenuCard`): insert rows and columns,
 * header row, merge and split, delete row, column, table. Pure, for the tests.
 */
object TableTools {
    fun all(s: TableState): List<TableTool> = listOf(
        TableTool("addRowBefore", "Insert row above", Ic.betweenHorizontalStart, true, false, false),
        TableTool("addRowAfter", "Insert row below", Ic.betweenHorizontalEnd, true, false, false),
        TableTool("addColumnBefore", "Insert column left", Ic.betweenVerticalStart, true, false, false),
        TableTool("addColumnAfter", "Insert column right", Ic.betweenVerticalEnd, true, false, false),
        TableTool("toggleHeaderRow", "Header row", Ic.panelTop, true, s.headerRow, false),
        TableTool("mergeCells", "Merge cells", Ic.tableCellsMerge, s.canMerge, false, false),
        TableTool("splitCell", "Split cell", Ic.tableCellsSplit, s.canSplit, false, false),
        TableTool("deleteRow", "Delete row", Ic.rows3, true, false, true),
        TableTool("deleteColumn", "Delete column", Ic.columns3, true, false, true),
        TableTool("deleteTable", "Delete table", Ic.trash, true, false, true),
    )

    /**
     * The buttons the ribbon shows before its Table menu: on a small window (<= 1023 dp) the two most used (row below, column
     * right), else the inserts, header row, merge and split; the deletes are in the menu only.
     */
    fun ribbon(s: TableState, small: Boolean): List<TableTool> {
        val ids = if (small) listOf("addRowAfter", "addColumnAfter")
        else listOf("addRowBefore", "addRowAfter", "addColumnBefore", "addColumnAfter", "toggleHeaderRow", "mergeCells", "splitCell")
        val tools = all(s)
        return ids.map { id -> tools.first { it.id == id } }
    }

    /** Phones have no ribbon: a Table button over the edited box while the caret is in a table (Apple's phone Table button). */
    fun phoneButton(phone: Boolean, state: TableState?, look: Boolean): Boolean = phone && state != null && !look
}

/** The phone's Table button (a pill over the box's top right) and, open, the table menu under it. */
@Composable
fun PhoneTableButton(state: TableState, open: Boolean, p: Palette, onToggle: () -> Unit, onRun: (String) -> Unit) {
    Column(horizontalAlignment = Alignment.End) {
        val shape = androidx.compose.foundation.shape.RoundedCornerShape(8.dp)
        Row(
            Modifier.height(28.dp).background(p.bgElevated, shape).border(1.dp, p.border, shape).tappable(onToggle)
                .padding(horizontal = 10.dp).testTag("phone-table"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            LIcon(Ic.table, 14.dp, p.text)
            WText("Table", 13f, p.text, weight = 500, lineHeight = 1f)
            LIcon(Ic.chevronDown, 12.dp, p.text2)
        }
        if (open) {
            Spacer(Modifier.height(6.dp))
            TableMenuCard(state, p, onRun)
        }
    }
}

/** The code block language select (the web's `<select>`, Apple's `CodeLanguageMenu`). Pure, for the tests. */
object CodeLang {
    /** The words for a language id: its label in the list, else "Auto-detect" for "" and the id itself otherwise. */
    fun name(id: String, list: List<CodeLanguage>): String = list.firstOrNull { it.id == id }?.label ?: if (id.isEmpty()) "Auto-detect" else id

    /** The menu's rows: Auto-detect and the engine's languages in its order; a language that is not listed (set elsewhere) goes first. */
    fun items(current: String, list: List<CodeLanguage>): List<CodeLanguage> {
        val base = if (list.none { it.id == "" }) listOf(CodeLanguage("", "Auto-detect")) + list else list
        return if (current.isNotEmpty() && base.none { it.id == current }) listOf(CodeLanguage(current, current)) + base else base
    }

    /** The engine call for a pick. */
    fun command(id: String): Pair<String, String> = "setCodeLanguage" to "{\"language\":${Suggestions.jsonString(id)}}"
}

/** Callout icons (the same set Apple's icon picker offers). */
val CALLOUT_EMOJI = listOf(
    "💡", "📝", "📌", "⚠️", "❗", "❓", "✅", "🔥", "⭐", "❤️", "🎯", "🚀", "🔒", "🔑", "🛠️", "🐛",
    "💻", "🧪", "📊", "💰", "📎", "🗓️", "⏰", "🧠", "📖", "🌱", "🌟", "🧭", "🏁", "💬", "📣", "🎉",
)

/** The callout emoji picker (the web's icon picker): a grid of [CALLOUT_EMOJI], the current one tinted. */
@Composable
fun EmojiMenu(current: String, p: Palette, onPick: (String) -> Unit) {
    EdMenuCard("Callout icon", 248.dp, p, 280.dp) {
        for (row in CALLOUT_EMOJI.chunked(6)) {
            Row {
                for (e in row) {
                    Box(
                        Modifier
                            .width(36.dp)
                            .height(36.dp)
                            .background(if (e == current) p.bgHover else androidx.compose.ui.graphics.Color.Transparent, RoundedCornerShape(6.dp))
                            .tappable { onPick(e) }
                            .testTag("callout-emoji-$e"),
                        contentAlignment = Alignment.Center,
                    ) { WText(e, 20f, p.text) }
                }
            }
        }
    }
}

/** A menu card of [width] (LOOK.md 4.9): padding 6, `--bg-elevated`, 1 dp border, radius 12, `--shadow-lg`, a 12/500 muted label first. */
@Composable
fun EdMenuCard(label: String, width: Dp, p: Palette, maxHeight: Dp, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Column(
        Modifier
            .width(width)
            .shadow(16.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .padding(6.dp),
    ) {
        WText(label, 12f, p.textMuted, Modifier.padding(start = 10.dp, top = 4.dp, bottom = 4.dp), weight = 500)
        Column(Modifier.heightIn(max = maxHeight).verticalScroll(rememberScrollState())) { content() }
    }
}

/** Every table command with words: the ribbon's Table menu. [onRun] runs one and closes the menu. */
@Composable
fun TableMenuCard(state: TableState, p: Palette, onRun: (String) -> Unit) {
    EdMenuCard("Table", 232.dp, p, 420.dp) {
        val tools = TableTools.all(state)
        for ((i, t) in tools.withIndex()) {
            if (i == 7) Box(Modifier.padding(vertical = 6.dp).height(1.dp).width(220.dp).background(p.border))
            Row(
                Modifier
                    .width(220.dp)
                    .height(32.dp)
                    .alpha(if (t.enabled) 1f else 0.4f)
                    .then(if (t.enabled) Modifier.tappable { onRun(t.id) } else Modifier)
                    .padding(horizontal = 10.dp)
                    .testTag("table-${t.id}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val c = if (t.danger) p.danger else p.textMuted
                Box(Modifier.width(18.dp), contentAlignment = Alignment.Center) { LIcon(t.icon, 15.dp, c) }
                WText(t.label, 14f, if (t.danger) p.danger else p.text, Modifier.weight(1f))
                if (t.pressed) LIcon(Ic.check, 14.dp, p.accent)
            }
        }
    }
}

/** The language list; the current one has the check. [onPick] sets it and closes the menu. */
@Composable
fun CodeLanguageMenu(current: String, list: List<CodeLanguage>, p: Palette, width: Dp, onPick: (String) -> Unit) {
    EdMenuCard("Code language", width, p, 360.dp) {
        for (l in CodeLang.items(current, list)) {
            Row(
                Modifier
                    .width(width - 12.dp)
                    .height(32.dp)
                    .background(if (l.id == current) p.bgHover else androidx.compose.ui.graphics.Color.Transparent, RoundedCornerShape(6.dp))
                    .tappable { onPick(l.id) }
                    .padding(horizontal = 10.dp)
                    .testTag("code-lang-${l.id.ifEmpty { "auto" }}"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                WText(l.label, 14f, p.text, Modifier.weight(1f))
                if (l.id == current) LIcon(Ic.check, 14.dp, p.accent)
            }
        }
    }
}

/**
 * The contextual Table group (only with the caret in a table): `--accent-soft` tint, 2 dp accent top border, radius 0 0 6 6, the
 * name in accent 600; its buttons, then the Table menu (every command with words).
 */
@Composable
fun TableRibbonGroup(m: RibbonMetrics, state: TableState, run: (String) -> Unit) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    EdRibbonSeparator(m)
    Row(
        Modifier
            .background(p.accentSoft, RoundedCornerShape(bottomStart = 6.dp, bottomEnd = 6.dp))
            .drawBehind { drawRect(p.accent, size = Size(size.width, 2.dp.toPx())) }
            .padding(end = 2.dp)
            .testTag("rb-table-group"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!m.small) WText("Table", 12f, p.accent, Modifier.padding(start = 6.dp, end = 2.dp), weight = 600)
        for (t in TableTools.ribbon(state, m.small)) {
            EdRibbonButton(t.icon, m, t.enabled, t.pressed, false, null, "rb-${t.id}") { open = false; run(t.id) }
        }
        Box {
            EdRibbonButton(Ic.table, m, true, open, true, null, "rb-table-menu") { open = !open }
            if (open) {
                RibbonPopup(m, { open = false }) {
                    TableMenuCard(state, p) { id ->
                        open = false
                        run(id)
                    }
                }
            }
        }
    }
}

/** The code language button (CodeXml, the language's name on wide windows, a caret) with its menu: only with the caret in a code block. */
@Composable
fun CodeLanguageButton(m: RibbonMetrics, language: String, list: List<CodeLanguage>, run: (String, String) -> Unit) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    EdRibbonSeparator(m)
    Box {
        Row(
            Modifier
                .height(m.height)
                .defaultMinSize(minWidth = m.minWidth)
                .tappable { open = !open }
                .padding(horizontal = m.pad)
                .testTag("rb-code-lang"),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LIcon(Ic.codeXml, m.icon, p.text2)
            if (!m.small) {
                Spacer(Modifier.width(4.dp))
                WText(CodeLang.name(language, list), 13f, p.text2, weight = 500)
            }
            Spacer(Modifier.width(2.dp))
            LIcon(Ic.chevronDown, 12.dp, p.text2, Modifier.alpha(0.7f))
        }
        if (open) {
            RibbonPopup(m, { open = false }) {
                CodeLanguageMenu(language, list, p, 200.dp) { id ->
                    open = false
                    CodeLang.command(id).let { (n, a) -> run(n, a) }
                }
            }
        }
    }
}
