package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.ui.tappable

/** The page title and icon rules (PageView.tsx's title input, IconPicker.tsx). Pure, for the tests. */
object PageTitleRules {
    /** What to write for a typed title: one line, trimmed, at most 200 characters; null when it is what the page has. */
    fun commit(current: String, typed: String): String? {
        val t = typed.replace('\n', ' ').replace('\r', ' ').trim().take(200)
        return if (t == current) null else t
    }

    /** The web's curated icons with their search words (src/editor/IconPicker.tsx, Apple's `IconPickerCard.emoji`). */
    val emoji: List<Pair<String, String>> = listOf(
        "📄" to "page document doc", "📝" to "memo note write", "📓" to "notebook",
        "📒" to "ledger notebook", "📚" to "books library", "📌" to "pin",
        "📎" to "clip attachment", "🗂️" to "folders index", "🗓️" to "calendar date",
        "⏰" to "alarm clock time", "✅" to "done check tick", "☑️" to "checkbox",
        "🎯" to "goal target", "🚀" to "launch rocket ship", "💡" to "idea bulb",
        "🔥" to "fire hot", "⭐" to "star favourite", "❤️" to "heart love",
        "⚠️" to "warning", "❗" to "important", "❓" to "question",
        "🔒" to "lock private secret", "🔑" to "key password", "🛠️" to "tools build",
        "⚙️" to "settings gear", "🐛" to "bug", "💻" to "computer laptop code",
        "🧪" to "test experiment", "📊" to "chart bar stats", "📈" to "growth up chart",
        "💰" to "money budget", "💳" to "card payment", "🧾" to "receipt invoice",
        "🏠" to "home house", "🏢" to "office work", "✈️" to "travel plane flight",
        "🌍" to "world globe", "🍽️" to "food meal recipe", "☕" to "coffee",
        "🏋️" to "gym workout", "🧘" to "health calm", "🎨" to "design art",
        "🎵" to "music", "🎬" to "film movie video", "📷" to "photo camera",
        "🎉" to "party celebrate", "🎁" to "gift", "👥" to "team people",
        "🤝" to "meeting deal", "💬" to "chat discussion", "📣" to "announce",
        "📧" to "email mail", "📞" to "phone call", "🧠" to "brain think",
        "📖" to "read book", "🌱" to "plant growth", "🌟" to "sparkle",
        "🧭" to "compass direction", "🗺️" to "map roadmap", "🏁" to "finish flag",
    )

    /** The icons matching a search (all of them for an empty one). */
    fun search(query: String): List<String> {
        val q = query.trim().lowercase()
        return emoji.filter { q.isEmpty() || it.second.contains(q) }.map { it.first }
    }

    /** Return in the search field: the first match, else what was typed when it holds an emoji (any pasted one), else nothing. */
    fun submit(query: String): String? {
        search(query).firstOrNull()?.let { if (query.isNotBlank()) return it }
        val t = query.trim()
        if (t.isEmpty()) return null
        val emojiLike = t.codePoints().anyMatch { cp -> cp >= 0x2190 && !Character.isLetterOrDigit(cp) }
        return if (emojiLike) t.take(16) else null
    }
}

/**
 * The page title, editable on a live page (`.page-title` input: 36/700, phone 28, -0.025 em, "Untitled" in `--border-strong`):
 * Enter or leaving the field writes it ([onRename] with the new title). Enter then goes into the page ([onEnter]: the web's
 * `TitleInput` onEnter focuses the editor); with no [onEnter] the field just lets go of the keyboard.
 */
@Composable
fun PageTitleField(title: String, size: Float, p: Palette, onRename: (String) -> Unit, onFocus: (Boolean) -> Unit, onEnter: (() -> Unit)? = null) {
    var value by remember(title) { mutableStateOf(TextFieldValue(title, TextRange(title.length))) }
    var focused by remember { mutableStateOf(false) }
    // A hardware Enter pressed here: the key's release is ours too (see onPreviewKeyEvent).
    val enterDown = remember { booleanArrayOf(false) }
    val focus = LocalFocusManager.current
    fun commit() {
        PageTitleRules.commit(title, value.text)?.let(onRename)
    }
    fun enter() {
        if (onEnter != null) onEnter() else focus.clearFocus()
    }
    Box(Modifier.heightIn(min = (size * 1.2f).dp), contentAlignment = Alignment.CenterStart) {
        if (value.text.isEmpty()) {
            Text("Untitled", color = p.borderStrong, style = WebType.style(size, 700, 1.2f, -0.025f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        BasicTextField(
            value = value,
            onValueChange = { v -> value = v.copy(text = v.text.replace("\n", "")) },
            textStyle = WebType.style(size, 700, 1.2f, -0.025f).copy(color = p.text),
            cursorBrush = SolidColor(p.accent),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { commit(); enter() }),
            modifier = Modifier
                .fillMaxWidth()
                .onFocusChanged { s ->
                    if (focused && !s.isFocused) commit()
                    if (!s.isFocused) enterDown[0] = false
                    focused = s.isFocused
                    onFocus(s.isFocused)
                }
                .onPreviewKeyEvent { e ->
                    if (e.key != Key.Enter && e.key != Key.NumPadEnter) return@onPreviewKeyEvent false
                    // Enter: the title is written on the press, and the field lets go only on the release, which it keeps.
                    // Letting go on the press sent the release to whatever took focus next: with a keyboard (not in touch
                    // mode) clearing focus focuses the first control, the page's Back, and a click (Enter's release on a
                    // focused clickable) closed the page.
                    when (e.nativeKeyEvent.action) {
                        android.view.KeyEvent.ACTION_DOWN -> if (e.nativeKeyEvent.repeatCount == 0) {
                            commit()
                            enterDown[0] = true
                        }
                        android.view.KeyEvent.ACTION_UP -> if (enterDown[0]) {
                            enterDown[0] = false
                            enter()
                        }
                    }
                    true
                }
                .testTag("page-title"),
        )
    }
}

/**
 * The icon picker (IconPicker.tsx, LOOK.md 4.9 popover): a search field, Random and Remove, a grid of the curated icons (32 x 32,
 * emoji 20); Return takes the first match, or any emoji typed or pasted. [onPick] with null removes the icon.
 */
@Composable
fun IconPickerCard(hasIcon: Boolean, p: Palette, phone: Boolean, onPick: (String?) -> Unit) {
    var query by remember { mutableStateOf("") }
    val shape = RoundedCornerShape(10.dp)
    val list = PageTitleRules.search(query)
    Column(
        Modifier
            .width(if (phone) 340.dp else 336.dp)
            .shadow(16.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .padding(8.dp)
            .testTag("icon-picker"),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Box(
                Modifier.weight(1f).height(32.dp).background(p.bg, RoundedCornerShape(8.dp)).border(1.dp, p.border, RoundedCornerShape(8.dp)).padding(horizontal = 10.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (query.isEmpty()) WText("Search icons…", 14f, p.textPlaceholder)
                BasicTextField(
                    value = query,
                    onValueChange = { query = it.replace("\n", "") },
                    singleLine = true,
                    textStyle = WebType.style(14f).copy(color = p.text),
                    cursorBrush = SolidColor(p.accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { PageTitleRules.submit(query)?.let { onPick(it) } }),
                    modifier = Modifier.fillMaxWidth().testTag("icon-search"),
                )
            }
            Ghost("Random", p) { onPick(PageTitleRules.emoji.random().first) }
            if (hasIcon) Ghost("Remove", p) { onPick(null) }
        }
        Column(Modifier.padding(top = 6.dp).height(240.dp).verticalScroll(rememberScrollState())) {
            for (row in list.chunked(if (phone) 9 else 9)) {
                Row(horizontalArrangement = Arrangement.spacedBy(2.dp), modifier = Modifier.padding(bottom = 2.dp)) {
                    for (e in row) {
                        Box(Modifier.size(32.dp).tappable { onPick(e) }.testTag("icon-$e"), contentAlignment = Alignment.Center) {
                            Text(e, fontSize = 20.sp, lineHeight = 24.sp, maxLines = 1, softWrap = false)
                        }
                    }
                }
            }
            if (list.isEmpty()) WText("No match. Paste any emoji and press Enter.", 12.5f, p.textMuted, Modifier.padding(4.dp), maxLines = 2)
        }
    }
}

@Composable
private fun Ghost(label: String, p: Palette, onClick: () -> Unit) {
    Box(Modifier.height(32.dp).tappable(onClick).padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
        WText(label, 13f, p.text2, weight = 500)
    }
}

/** The picker as a popup under the icon row (it takes focus: its search field types). */
@Composable
fun IconPickerPopup(y: Int, hasIcon: Boolean, p: Palette, phone: Boolean, onPick: (String?) -> Unit, onDismiss: () -> Unit) {
    Popup(offset = IntOffset(0, y), onDismissRequest = onDismiss, properties = PopupProperties(focusable = true)) {
        IconPickerCard(hasIcon, p, phone, onPick)
    }
}
