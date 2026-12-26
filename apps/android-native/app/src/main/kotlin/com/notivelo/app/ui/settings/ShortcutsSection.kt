package com.notivelo.app.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal

/** One shortcut: what it does and its keys ("Ctrl", "B"), as `.shortcut` rows show them. */
class Shortcut(val title: String, val keys: List<String>)

/** The keys the editor answers to with a hardware keyboard on a tablet or a phone, and what typing starts. */
object Shortcuts {
    val groups: List<Pair<String, List<Shortcut>>> = listOf(
        "Text" to listOf(
            Shortcut("Bold", listOf("Ctrl", "B")),
            Shortcut("Italic", listOf("Ctrl", "I")),
            Shortcut("Underline", listOf("Ctrl", "U")),
            Shortcut("Select all", listOf("Ctrl", "A")),
            Shortcut("Copy", listOf("Ctrl", "C")),
            Shortcut("Cut", listOf("Ctrl", "X")),
            Shortcut("Paste", listOf("Ctrl", "V")),
        ),
        "History" to listOf(
            Shortcut("Undo", listOf("Ctrl", "Z")),
            Shortcut("Redo", listOf("Ctrl", "Shift", "Z")),
            Shortcut("Redo", listOf("Ctrl", "Y")),
        ),
        "Lists and menus" to listOf(
            Shortcut("Indent a list item", listOf("Tab")),
            Shortcut("Outdent a list item", listOf("Shift", "Tab")),
            Shortcut("Close a menu", listOf("Esc")),
            Shortcut("Insert block menu", listOf("/")),
            Shortcut("Turn line into task", listOf("Ctrl", "Enter")),
            Shortcut("Link to a page", listOf("[[")),
            Shortcut("Mention someone", listOf("@")),
        ),
    )
}

/** Keyboard shortcuts (`ShortcutList`): the groups' rows in one card, `<kbd>` chips at the right. */
@Composable
internal fun ShortcutsSection() {
    val p = pal()
    val k = bodyScale()
    SettingsCard {
        Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
            for ((group, list) in com.notivelo.app.ui.palette.ShortcutList.groups) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    WText(group, 12f, p.textMuted, Modifier.padding(bottom = 4.dp), weight = 600, lineHeight = 1.3f)
                    for (s in list) {
                        Row(Modifier.fillMaxWidth().height(32.dp), verticalAlignment = Alignment.CenterVertically) {
                            WText(s.title, 14f * k, p.text, Modifier.weight(1f), lineHeight = 1.3f)
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { for (key in s.keys) Kbd(key) }
                        }
                    }
                }
            }
        }
    }
}

/** A key cap (`kbd`): subtle fill, 1 dp border, radius 5, 12 dp text. */
@Composable
internal fun Kbd(key: String) {
    val p = pal()
    val shape = RoundedCornerShape(5.dp)
    Row(
        Modifier.height(22.dp).background(p.bgSubtle, shape).border(1.dp, p.borderStrong, shape).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        WText(key, 12f, p.text2, weight = 500, lineHeight = 1f)
    }
}
