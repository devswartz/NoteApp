package com.notivelo.app.edit

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.core.ViewLine
import com.notivelo.core.ViewMarkKind
import com.notivelo.core.ViewRender

/**
 * What the link editor opens on (view offsets): the selection, or the whole link around a caret ([widened]: the view selects
 * it first, so the engine's `editLink` / `unsetLink` work on that stretch), the text shown in Text and the link's address.
 */
data class LinkPrefill(val from: Int, val to: Int, val text: String, val href: String, val widened: Boolean)

/** The view asks for the link editor: what it opens on and where (px in the text view): [x] the selection's start, [below] under its last line, [top] over its first. */
class LinkRequest(val prefill: LinkPrefill, val x: Int, val below: Int, val top: Int)

/**
 * The link editor's rules (today's `src/editor/LinkEditor.tsx`, Apple's `LinkEditorView`, Windows' `BoxTextView.Links`): two
 * fields, Text and Address; Enter applies through the engine's `editLink {text, href}` (the engine normalises the address and an
 * empty one unlinks); Open link and Remove link (`unsetLink`) when the selection is a link. Pure, for the tests.
 */
object LinkEdit {
    /** The address of the link on the character at [offset], if it is linked. */
    fun hrefAt(r: ViewRender, offset: Int): String? {
        val line = lineAt(r, offset) ?: return null
        val col = offset - line.offset.toInt()
        if (col < 0 || col >= line.len.toInt()) return null
        for (run in line.runs) {
            val a = run.from.toInt()
            val b = a + run.len.toInt()
            if (col in a until b) return run.marks.firstOrNull { it.kind == ViewMarkKind.LINK }?.value
        }
        return null
    }

    /** The linked stretch with address [href] around the character at [offset] (contiguous runs of the line), as view offsets. */
    fun spanAt(r: ViewRender, offset: Int, href: String): Pair<Int, Int>? {
        val line = lineAt(r, offset) ?: return null
        val base = line.offset.toInt()
        val col = offset - base
        val runs = line.runs.map { Triple(it.from.toInt(), it.from.toInt() + it.len.toInt(), it.marks.any { m -> m.kind == ViewMarkKind.LINK && m.value == href }) }
        val at = runs.indexOfFirst { col >= it.first && col < it.second }
        if (at < 0 || !runs[at].third) return null
        var i = at
        while (i > 0 && runs[i - 1].third && runs[i - 1].second == runs[i].first) i--
        var j = at
        while (j < runs.size - 1 && runs[j + 1].third && runs[j + 1].first == runs[j].second) j++
        return (base + runs[i].first) to (base + runs[j].second)
    }

    private fun lineAt(r: ViewRender, offset: Int): ViewLine? {
        if (offset < 0) return null
        return r.view.lines.lastOrNull { it.isText && it.offset.toInt() <= offset && offset < it.offset.toInt() + it.len.toInt() }
    }

    /**
     * Whether Ctrl+K edits a link (the web's `openLinkEditor` from the key): only with text selected, or with the caret in (or right
     * after) a link. With a bare caret the key opens the search palette instead.
     */
    fun wantsKey(p: LinkPrefill): Boolean = p.to > p.from || p.href.isNotEmpty()

    /** What the editor shows for frame [r]: a caret in (or right after) a link takes the whole link; a range keeps itself. */
    fun prefill(r: ViewRender): LinkPrefill {
        val sel = r.view.selection
        var from = minOf(sel.anchor, sel.head).toInt()
        var to = maxOf(sel.anchor, sel.head).toInt()
        var href = ""
        var widened = false
        if (from == to) {
            val before = hrefAt(r, from - 1)
            val h = before ?: hrefAt(r, from)
            if (h != null) {
                val span = spanAt(r, if (before != null) from - 1 else from, h)
                if (span != null) {
                    href = h
                    from = span.first
                    to = span.second
                    widened = true
                }
            }
        } else {
            href = hrefAt(r, from) ?: ""
        }
        val text = r.view.text
        val shown = if (to > from && to <= text.length) text.substring(from, to).replace('\n', ' ') else ""
        return LinkPrefill(from, to, shown, href, widened)
    }

    /** The engine call for Apply (null: nothing to do, both fields empty). The address goes as typed: the engine normalises it. */
    fun apply(text: String, href: String): Pair<String, String>? {
        val h = href.trim()
        if (h.isEmpty() && text.isEmpty()) return null
        return "editLink" to "{\"text\":${Suggestions.jsonString(text)},\"href\":${Suggestions.jsonString(h)}}"
    }

    /** What Open link opens: only http, https and mailto (as the web's read-only text); a bare "example.com" is taken as https. */
    fun openable(href: String): String? {
        var t = href.trim()
        if (t.isEmpty()) return null
        if (!t.contains(':') && t.contains('.') && !t.contains(' ')) t = "https://$t"
        val lower = t.lowercase()
        return if (lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("mailto:")) t else null
    }

    /** The card's width: 360, the screen less 16 at most. */
    fun width(screenDp: Float): Float = minOf(360f, screenDp - 16f)
}

/** One of the editor's fields (`.input`): 34 high, padding 0 10, 1 dp `--border`, radius 8, `--bg`; focused: accent border and a 3 dp accent-soft ring. */
@Composable
private fun LinkField(
    value: TextFieldValue,
    onValue: (TextFieldValue) -> Unit,
    placeholder: String,
    phone: Boolean,
    url: Boolean,
    p: Palette,
    focus: FocusRequester,
    tag: String,
    onEnter: () -> Unit,
    onEscape: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    val ring = RoundedCornerShape(11.dp)
    Box(
        modifier
            .height(40.dp)
            .then(if (focused) Modifier.border(3.dp, p.accentSoft, ring) else Modifier)
            .padding(3.dp)
            .background(p.bg, shape)
            .border(1.dp, if (focused) p.accent else p.border, shape)
            .padding(horizontal = 10.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (value.text.isEmpty()) WText(placeholder, if (phone) 16f else 14f, p.textPlaceholder)
        BasicTextField(
            value = value,
            onValueChange = onValue,
            singleLine = true,
            textStyle = WebType.style(if (phone) 16f else 14f).copy(color = p.text),
            cursorBrush = SolidColor(p.accent),
            keyboardOptions = KeyboardOptions(
                keyboardType = if (url) KeyboardType.Uri else KeyboardType.Text,
                imeAction = ImeAction.Done,
                autoCorrectEnabled = false,
            ),
            keyboardActions = KeyboardActions(onDone = { onEnter() }),
            modifier = Modifier
                .fillMaxWidth()
                .focusRequester(focus)
                .onFocusChanged { focused = it.isFocused }
                .onPreviewKeyEvent { e ->
                    when {
                        e.nativeKeyEvent.action != android.view.KeyEvent.ACTION_DOWN -> false
                        e.key == Key.Enter || e.key == Key.NumPadEnter -> { onEnter(); true }
                        e.key == Key.Escape -> { onEscape(); true }
                        else -> false
                    }
                }
                .testTag(tag),
        )
    }
}

/**
 * The link editor card (LinkEditor.tsx; LOOK.md 4.9 popover): `--bg-elevated`, 1 dp border, radius 12, `--shadow-lg`, padding 6,
 * gap 4; labels "Text" and "Address" 56 wide at 12, 70 % opacity; with a link, Open link (ExternalLink) and Remove link (Link2Off)
 * 32 x 32 after the address. The address field has the keyboard first when there is text or a link, else the text field.
 */
@Composable
fun LinkEditorCard(
    prefill: LinkPrefill,
    widthDp: Float,
    phone: Boolean,
    p: Palette,
    onApply: (String, String) -> Unit,
    onRemove: () -> Unit,
    onOpen: (String) -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    autoFocus: Boolean = true,
) {
    var text by remember(prefill) { mutableStateOf(TextFieldValue(prefill.text, TextRange(prefill.text.length))) }
    var address by remember(prefill) { mutableStateOf(TextFieldValue(prefill.href, TextRange(0, prefill.href.length))) }
    val textFocus = remember { FocusRequester() }
    val addressFocus = remember { FocusRequester() }
    val hasLink = prefill.href.isNotEmpty()
    val apply = { onApply(text.text, address.text) }
    if (autoFocus) {
        LaunchedEffect(prefill) {
            try {
                if (hasLink || prefill.text.isNotEmpty()) addressFocus.requestFocus() else textFocus.requestFocus()
            } catch (_: IllegalStateException) {
            }
        }
    }
    val shape = RoundedCornerShape(12.dp)
    Column(
        modifier
            .width(widthDp.dp)
            .shadow(16.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .padding(3.dp)
            .testTag("link-editor"),
        verticalArrangement = Arrangement.spacedBy(0.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            WText("Text", 12f, p.text.copy(alpha = 0.7f), Modifier.padding(start = 3.dp).width(56.dp))
            LinkField(text, { text = it }, "Text to display", phone, false, p, textFocus, "link-text", apply, onCancel, Modifier.weight(1f))
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            WText("Address", 12f, p.text.copy(alpha = 0.7f), Modifier.padding(start = 3.dp).width(56.dp))
            LinkField(address, { address = it }, "Paste or type a link…", phone, true, p, addressFocus, "link-address", apply, onCancel, Modifier.weight(1f))
            if (hasLink) {
                LinkIconButton(Ic.externalLink, p, "link-open") { onOpen(address.text) }
                LinkIconButton(Ic.link2Off, p, "link-remove") { onRemove() }
            }
        }
    }
}

@Composable
private fun LinkIconButton(icon: Int, p: Palette, tag: String, onClick: () -> Unit) {
    Box(
        Modifier
            .padding(start = 4.dp)
            .size(32.dp)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClick)
            .testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        LIcon(icon, 15.dp, p.text2)
    }
}
