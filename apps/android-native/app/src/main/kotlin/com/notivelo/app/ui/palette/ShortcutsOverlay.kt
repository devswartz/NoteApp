package com.notivelo.app.ui.palette

import androidx.compose.ui.res.stringResource
import com.notivelo.app.R
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.settings.Kbd
import com.notivelo.app.ui.settings.Shortcut
import com.notivelo.app.ui.settings.Shortcuts

/** The `?` overlay's lines: the shell's own chords, then the editor's (the same list Settings > Keyboard shortcuts shows). */
object ShortcutList {
    val shell: Pair<String, List<Shortcut>> = "Navigation" to listOf(
        Shortcut("Search or run a command", listOf("Ctrl", "K")),
        Shortcut("Search", listOf("Ctrl", "Shift", "F")),
        // With a page open (PageFind.kt).
        Shortcut("Find in page", listOf("Ctrl", "F")),
        Shortcut("Find next", listOf("Ctrl", "G")),
        Shortcut("Find previous", listOf("Shift", "Ctrl", "G")),
        Shortcut("Print the page", listOf("Ctrl", "P")),
        Shortcut("Keyboard shortcuts", listOf("Ctrl", "/")),
        Shortcut("Toggle sidebar", listOf("Ctrl", "\\")),
        Shortcut("Collapse or show the ribbon", listOf("Ctrl", "F1")),
        Shortcut("Next region", listOf("F6")),
        Shortcut("Previous region", listOf("Shift", "F6")),
        // The web's plain keys (PlainKeys), when nothing is being typed.
        Shortcut("Keyboard shortcuts", listOf("?")),
        Shortcut("New task", listOf("Q")),
        Shortcut("New page", listOf("N")),
        Shortcut("Go to Today", listOf("G", "then", "T")),
        Shortcut("Go to My Tasks", listOf("G", "then", "M")),
        Shortcut("Go to Upcoming", listOf("G", "then", "U")),
        Shortcut("Go to Team", listOf("G", "then", "E")),
        Shortcut("Go to All tasks", listOf("G", "then", "A")),
        Shortcut("Tasks as calendar or list", listOf("G", "then", "C")),
        Shortcut("Go to Notes", listOf("G", "then", "N")),
        Shortcut("Go to Activity", listOf("G", "then", "V")),
        Shortcut("Go to Trash", listOf("G", "then", "R")),
        Shortcut("Go to Settings", listOf("G", "then", "S")),
    )

    val groups: List<Pair<String, List<Shortcut>>> = listOf(shell) + Shortcuts.groups

    /** The groups with only the rows whose title has [filter] in it (case blind); a group with no row left goes. */
    fun filtered(filter: String, groups: List<Pair<String, List<Shortcut>>> = ShortcutList.groups): List<Pair<String, List<Shortcut>>> {
        val f = filter.trim().lowercase()
        if (f.isEmpty()) return groups
        // A group whose name matches keeps all its rows (Apple's overlay).
        return groups.mapNotNull { (g, rows) -> (if (f in g.lowercase()) rows else rows.filter { f in it.title.lowercase() }).takeIf { it.isNotEmpty() }?.let { g to it } }
    }
}

/** The shortcuts overlay (`ShortcutsHelp`): a modal card with a title, a filter field and the shortcuts by group. */
@Composable
fun ShortcutsOverlay(onClose: () -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(12.dp)
    var filter by remember { mutableStateOf("") }
    Dialog(onDismissRequest = onClose) {
        Column(
            Modifier.widthIn(max = 560.dp).fillMaxWidth().heightIn(max = 640.dp)
                .background(p.bgElevated, shape).border(1.dp, p.border, shape).padding(start = 24.dp, end = 24.dp, top = 24.dp, bottom = 16.dp)
                .testTag("shortcuts-overlay"),
        ) {
            Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                WText(stringResource(R.string.shortcuts_keyboardShortcuts), 18f, p.text, Modifier.weight(1f), weight = 650, lineHeight = 1.3f)
                val field = RoundedCornerShape(8.dp)
                BasicTextField(
                    value = filter, onValueChange = { filter = it }, singleLine = true,
                    textStyle = WebType.style(13f, 400, 1.3f).copy(color = p.text), cursorBrush = SolidColor(p.accent),
                    modifier = Modifier.width(150.dp).height(30.dp).background(p.bg, field).border(1.dp, p.borderStrong, field).testTag("shortcuts-filter"),
                    decorationBox = { inner ->
                        Row(Modifier.fillMaxWidth().height(30.dp).padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                if (filter.isEmpty()) WText(stringResource(R.string.shortcuts_filter), 13f, p.textPlaceholder, lineHeight = 1.3f)
                                inner()
                            }
                        }
                    },
                )
            }
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                val groups = ShortcutList.filtered(filter)
                for ((group, rows) in groups) {
                    Column {
                        WText(group, 12f, p.textMuted, Modifier.padding(bottom = 4.dp), weight = 600, lineHeight = 1.3f)
                        for (s in rows) {
                            Row(Modifier.fillMaxWidth().height(32.dp), verticalAlignment = Alignment.CenterVertically) {
                                WText(s.title, 14f, p.text, Modifier.weight(1f), lineHeight = 1.3f)
                                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                                    // "then" between the keys of a sequence is a word, not a key (Apple's overlay).
                                    for (k in s.keys) if (k == "then") WText(stringResource(R.string.shortcuts_then), 12f, p.textMuted, lineHeight = 1.3f) else Kbd(k)
                                }
                            }
                        }
                    }
                }
                if (groups.isEmpty()) WText("No shortcuts match.", 14f, p.textMuted, lineHeight = 1.3f)
            }
        }
    }
}
