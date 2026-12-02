package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.TrashedPage
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPagePalette
import com.notivelo.app.look.WText
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.settings.AccountActions
import com.notivelo.app.ui.tappable
import com.notivelo.core.PageMeta

/** The banner's words (the web's `.trash-banner`). */
const val TRASH_BANNER = "This page is in the Trash. It is read-only until you restore it."

/** Whether the Restore button shows: viewers cannot change the tree. */
fun canRestoreTrashed(role: String?) = role != "viewer"

/**
 * A page from the Trash opened read-only (PageView.tsx, `trashed`; Apple's `TrashedPageScreen`): the saved document drawn with
 * nothing to edit under the banner and its Restore button. The tablet's bar leads back to the Trash list; on phones the back
 * key does ([com.notivelo.app.data.ShellActions.settingsBack]).
 */
@Composable
fun TrashedPageScreen(state: AppState, page: TrashedPage, actions: AccountActions, phone: Boolean, modifier: Modifier = Modifier) {
    val p = LocalPagePalette.current
    Column(modifier.fillMaxSize().background(p.bg).testTag("trashed-page")) {
        if (!phone) {
            Row(
                Modifier.fillMaxWidth().height(48.dp).background(p.bg).hairline(p.border).padding(start = 14.dp, end = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    Modifier.testTag("trashed-back").height(28.dp).tappable { actions.closeTrashedPage() }.padding(horizontal = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    LIcon(Ic.chevronLeft, 14.dp, p.text2)
                    WText("Trash", 13f, p.text2, lineHeight = 1.3f)
                }
            }
        }
        Row(
            Modifier.padding(start = if (phone) 12.dp else 16.dp, end = if (phone) 12.dp else 16.dp, top = if (phone) 8.dp else 12.dp, bottom = 8.dp)
                .fillMaxWidth()
                .background(p.bgElevated, RoundedCornerShape(8.dp))
                .border(1.dp, p.border, RoundedCornerShape(8.dp))
                .padding(vertical = 8.dp, horizontal = 14.dp)
                .testTag("trash-banner"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            LIcon(Ic.trash, 15.dp, p.text)
            WText(TRASH_BANNER, 13f, p.text, Modifier.weight(1f), lineHeight = 1.4f, maxLines = 3)
            if (canRestoreTrashed(state.workspace?.role)) {
                Box(
                    Modifier.testTag("trash-restore").height(32.dp).alpha(if (page.restoring) 0.5f else 1f)
                        .background(p.bgElevated, RoundedCornerShape(8.dp)).border(1.dp, p.border, RoundedCornerShape(8.dp))
                        .then(if (page.restoring) Modifier else Modifier.tappable { actions.restoreTrashedPage() })
                        .padding(horizontal = 12.dp),
                    contentAlignment = Alignment.Center,
                ) { WText(if (page.restoring) "Restoring…" else "Restore", 14f, p.text, weight = 500, lineHeight = 1f) }
            }
        }
        val info = page.info
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                info != null -> ReadOnlyCanvas(
                    state,
                    PageMeta(id = page.id, sectionId = "", title = page.title, icon = null, position = 0.0, updatedAt = "", locked = false),
                    info, phone,
                )
                page.failed != null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.TopCenter) { WText(page.failed, 14f, p.textMuted, lineHeight = 1.5f, maxLines = 4) }
            }
        }
    }
}
