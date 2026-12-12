package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.tappable
import com.notivelo.core.BacklinkInfo

/** The pages that link to the open page (`Core.backlinks`), as the shell last loaded them ([ShellActions.loadBacklinks]). Compose state. */
object PageBacklinks {
    var pageId by mutableStateOf<String?>(null)
        private set
    var list by mutableStateOf<List<BacklinkInfo>>(emptyList())
        private set

    fun put(page: String, links: List<BacklinkInfo>) {
        pageId = page
        list = links
    }

    /** "Linked from 1 page", "Linked from 3 pages". */
    fun label(count: Int): String = "Linked from $count ${if (count == 1) "page" else "pages"}"

    /** Where a linking page lives: "Notebook › Section". */
    fun place(l: BacklinkInfo): String = listOf(l.notebookName, l.sectionName).filter { it.isNotEmpty() }.joinToString(" › ")
}

/**
 * "Linked from N pages" (PageView.tsx `Backlinks`; Apple's `BacklinksBar`): a bar at the bottom of the page that opens into the
 * list (icon or FileText, title, "Notebook › Section"); a row opens that page. Looked up again when any page in the tree is saved.
 */
@Composable
fun BacklinksBar(pageId: String, version: String, p: Palette, actions: ShellActions) {
    LaunchedEffect(pageId, version) { actions.loadBacklinks(pageId) }
    var open by remember(pageId) { mutableStateOf(false) }
    val links = if (PageBacklinks.pageId == pageId) PageBacklinks.list else emptyList()
    if (links.isEmpty()) return
    Column(Modifier.fillMaxWidth().background(p.bg).hairline(p.border, top = true).testTag("backlinks")) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 34.dp).tappable { open = !open }.padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            LIcon(Ic.link2, 13.dp, p.textMuted)
            WText(PageBacklinks.label(links.size), 12f, p.textMuted, weight = 600)
            Spacer(Modifier.weight(1f))
            LIcon(if (open) Ic.chevronDown else Ic.chevronUp, 13.dp, p.textMuted)
        }
        if (open) {
            Column(Modifier.heightIn(max = 220.dp).verticalScroll(rememberScrollState()).padding(bottom = 6.dp)) {
                for (l in links) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 34.dp).tappable { actions.openPage(l.pageId) }.padding(horizontal = 14.dp).testTag("backlink-${l.pageId}"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(Modifier.width(18.dp), contentAlignment = Alignment.Center) {
                            val icon = l.icon
                            if (!icon.isNullOrEmpty()) Text(icon, fontSize = 13.sp, maxLines = 1, softWrap = false) else LIcon(Ic.fileText, 15.dp, p.textMuted)
                        }
                        WText(l.title.ifEmpty { "Untitled" }, 14f, p.text, Modifier.weight(1f))
                        WText(PageBacklinks.place(l), 12f, p.textMuted, Modifier.widthIn(max = 220.dp))
                    }
                }
            }
        }
    }
}
