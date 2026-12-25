package com.notivelo.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.testTag
import com.notivelo.app.ui.palette.LocalShellUi
import com.notivelo.app.ui.palette.PaletteCommand
import com.notivelo.app.ui.palette.PaletteCommands
import com.notivelo.app.ui.palette.PaletteContext
import com.notivelo.app.ui.palette.PaletteItem
import com.notivelo.app.ui.palette.PaletteModel
import com.notivelo.app.ui.palette.PaletteSection
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.input.ImeAction
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Due
import com.notivelo.app.data.SearchGroup
import com.notivelo.app.data.SearchKind
import com.notivelo.app.data.SearchRow
import com.notivelo.app.data.SearchView
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.core.SnippetRun

/** The search highlight (LOOK.md 1: `mark`). */
private val Mark = Color(0x59FACC15)

/**
 * The search palette (LOOK.md 4.12, `CommandPalette.tsx`): over the screen a dimmed backdrop and, on tablets, a 620 dp modal near
 * the top, on phones a sheet from the top edge. Empty: the recent pages; typed: pages and tasks as the core ranks them, then "Create task".
 */
@Composable
fun SearchPalette(state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier) {
    val search = state.search ?: return
    val p = pal()
    val shellUi = LocalShellUi.current
    val sections = PaletteModel.sections(SearchView.groups(state), search.query, PaletteCommands.forDevice(shellUi.appLock))
    val flat = PaletteModel.flat(sections)
    var active by remember(search.query) { mutableIntStateOf(0) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { try { focus.requestFocus() } catch (e: Exception) { } }
    val shape = if (phone) RoundedCornerShape(bottomStart = 16.dp, bottomEnd = 16.dp) else RoundedCornerShape(14.dp)
    fun open(row: SearchRow) {
        actions.closeSearch()
        when (row.kind) {
            SearchKind.Page -> actions.openPage(row.id)
            SearchKind.Task -> actions.openTask(row.id)
            SearchKind.Create -> actions.newTaskFrom(row.label)
        }
    }
    fun run(item: PaletteItem) {
        val command = item.command
        if (command != null) {
            actions.closeSearch()
            command.run(PaletteContext(actions, shellUi))
        } else item.row?.let(::open)
    }
    Box(modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().background(p.bgOverlay).tappable { actions.closeSearch() })
        Column(
            Modifier
                .align(Alignment.TopCenter)
                .padding(top = if (phone) 0.dp else 100.dp)
                .widthIn(max = if (phone) 10000.dp else 620.dp)
                .fillMaxWidth()
                .shadow(24.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                .background(p.bgElevated, shape)
                .then(if (phone) Modifier.statusBarsPadding() else Modifier),
        ) {
            Row(
                Modifier.fillMaxWidth().height(52.dp).hairline(p.border).padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                LIcon(Ic.search, 18.dp, p.textMuted)
                BasicTextField(
                    value = search.query,
                    onValueChange = actions::setSearchQuery,
                    singleLine = true,
                    textStyle = WebType.style(16f, 400, 1.3f).copy(color = p.text),
                    cursorBrush = SolidColor(p.accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { flat.getOrNull(active)?.let(::run) }),
                    modifier = Modifier.weight(1f).focusRequester(focus).onPreviewKeyEvent { e ->
                        paletteKey(e, flat.size, active, { active = it }, actions::closeSearch, alt = { PaletteModel.altTask(flat.getOrNull(active))?.also(actions::toggleTask) != null }) { flat.getOrNull(active)?.let(::run) }
                    },
                    decorationBox = { inner ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (search.query.isEmpty()) WText("Search pages and tasks…", 16f, p.textPlaceholder, lineHeight = 1.3f)
                            inner()
                        }
                    },
                )
            }
            // Unified workspaces: search every workspace, or only the chips that are on.
            com.notivelo.app.ui.tasks.WorkspaceChips(state, state.searchWorkspaces, Modifier.fillMaxWidth().hairline(p.border).padding(horizontal = 12.dp, vertical = 8.dp)) { actions.setSearchWorkspaces(it) }
            Column(
                Modifier.heightIn(max = if (phone) 520.dp else 380.dp).verticalScroll(rememberScrollState()).padding(horizontal = 6.dp, vertical = 4.dp),
            ) {
                var at = 0
                for (sec in sections) {
                    Section(sec, phone, activeIndex = active, start = at, state, ::run)
                    at += sec.items.size
                }
                if (SearchView.empty(state) && sections.none { it.title == PaletteModel.ACTIONS }) WText("No results", 14f, p.textMuted, Modifier.fillMaxWidth().padding(vertical = 14.dp), align = TextAlign.Center)
                Spacer(Modifier.height(4.dp))
            }
        }
    }
}

@Composable
private fun Section(sec: PaletteSection, phone: Boolean, activeIndex: Int, start: Int, state: AppState, onRun: (PaletteItem) -> Unit) {
    val p = pal()
    if (sec.title.isNotEmpty()) {
        WText(sec.title.uppercase(), 11.5f, p.textMuted, Modifier.padding(start = 10.dp, top = 10.dp, bottom = 4.dp), weight = 600, tracking = 0.04f)
    }
    sec.items.forEachIndexed { i, item ->
        val active = start + i == activeIndex
        item.command?.let { CommandRow(it, phone, active) { onRun(item) } } ?: item.row?.let { ResultRow(it, phone, active, state) { onRun(item) } }
    }
}

/**
 * Up / Down move the highlight, Enter runs it (the palette's list keys; Tab and Escape are the system's). Ctrl/Cmd+Enter tries [alt]
 * first (a task is completed or reopened, the palette staying open); where that does nothing it runs the line.
 */
private fun paletteKey(e: androidx.compose.ui.input.key.KeyEvent, count: Int, active: Int, setActive: (Int) -> Unit, close: () -> Unit, alt: () -> Boolean, run: () -> Unit): Boolean {
    if (e.type != KeyEventType.KeyDown) return false
    return when (e.key) {
        Key.DirectionDown -> { setActive(PaletteModel.move(active, 1, count)); true }
        Key.DirectionUp -> { setActive(PaletteModel.move(active, -1, count)); true }
        Key.Enter, Key.NumPadEnter -> { if (!((e.isCtrlPressed || e.isMetaPressed) && alt())) run(); true }
        Key.Escape -> { close(); true }
        else -> false
    }
}

/** An action: its icon, title and, at the right, its keys or its group (`.palette-item` with `sub`). */
@Composable
private fun CommandRow(c: PaletteCommand, phone: Boolean, active: Boolean, onRun: () -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(if (phone) 44.dp else 38.dp)
            .background(if (active) p.bgHover else Color.Transparent, RoundedCornerShape(8.dp))
            .tappable(onRun)
            .padding(horizontal = 8.dp)
            .testTag("palette-" + c.id),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) { LIcon(c.icon, 16.dp, p.text2) }
        Text(c.title, color = p.text, style = WebType.style(if (phone) 16f else 13.5f, 400, 1.3f), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Text(c.keys ?: c.group, color = p.textMuted, style = WebType.style(if (phone) 13f else 12.5f, 400, 1.3f), maxLines = 1)
    }
}

@Composable
private fun ResultRow(row: SearchRow, phone: Boolean, active: Boolean, state: AppState, onOpen: () -> Unit) {
    val p = pal()
    val today = LocalToday.current
    val shape = RoundedCornerShape(8.dp)
    val labelSize = if (phone) 16f else 13.5f
    val subSize = if (phone) 13f else 12.5f
    Row(
        Modifier
            .fillMaxWidth()
            .height(if (phone) 44.dp else 38.dp)
            .background(if (active) p.bgHover else Color.Transparent, shape)
            .tappable(onOpen)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) {
            when {
                row.kind == SearchKind.Create -> LIcon(Ic.plus, 16.dp, p.text2)
                row.kind == SearchKind.Task -> LIcon(Ic.circleCheck, 16.dp, if (row.done) p.success else p.text2)
                !row.icon.isNullOrEmpty() -> WText(row.icon, 14f, p.text, lineHeight = 1f)
                else -> LIcon(Ic.fileText, 16.dp, p.text2)
            }
        }
        if (row.kind == SearchKind.Create) {
            Text(createLabel(row.label), color = p.text, style = WebType.style(labelSize, 400, 1.3f), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            return@Row
        }
        Text(
            row.label, color = if (row.done) p.textMuted else p.text,
            style = WebType.style(labelSize, 400, 1.3f).copy(textDecoration = if (row.done) TextDecoration.LineThrough else null),
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = row.snippet.isEmpty()),
        )
        val sub = subtitle(row, today)
        if (sub.isNotEmpty()) {
            Text(
                sub, color = p.textMuted, style = WebType.style(subSize, 400, 1.3f), maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = if (row.snippet.isEmpty()) Modifier.widthIn(max = 220.dp) else Modifier.weight(1f),
            )
        }
    }
}

/** Create task “q” with the query in bold. */
private fun createLabel(q: String): AnnotatedString = buildAnnotatedString {
    append("Create task “")
    withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(q) }
    append("”")
}

/** A page: "path · …snippet" with the matched words marked; a task: its due date, or the matched description. */
private fun subtitle(row: SearchRow, today: java.time.LocalDate): AnnotatedString = buildAnnotatedString {
    if (row.kind == SearchKind.Task && row.snippet.isEmpty()) {
        Due.words(row.dueDate, row.dueTime, today)?.let { append(it) }
        return@buildAnnotatedString
    }
    if (row.path.isNotEmpty()) append(row.path)
    if (row.snippet.isNotEmpty()) {
        if (row.path.isNotEmpty()) append(" · ")
        for (run in row.snippet) appendRun(run)
    }
}

private fun AnnotatedString.Builder.appendRun(run: SnippetRun) {
    if (run.matched) withStyle(SpanStyle(background = Mark)) { append(run.text) } else append(run.text)
}
