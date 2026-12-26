package com.notivelo.app.ui.phone

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.pages.Favourites
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.tappable
import com.notivelo.core.PageMeta

/**
 * The favourite pages the phone's Notes screen lists (the web's NotesHome.tsx, `favPages`): every workspace's, as the screen
 * lists every workspace's notebooks, each once, in the order they were added; a page that is gone is left out.
 * [index] is the tree of all the workspaces together.
 */
fun phoneFavourites(index: TreeIndex?, favourites: Map<String, List<String>>): List<PageMeta> =
    if (index == null) emptyList() else Favourites.pages(index, favourites.values.flatten().distinct())

/** The Favourites group at the top of the phone's Notes screen: nothing at all when there are no favourites. */
@Composable
fun PhoneFavouritesGroup(state: AppState, index: TreeIndex?, actions: ShellActions) {
    val favourites = phoneFavourites(index, state.pages.favourites)
    if (favourites.isEmpty()) return
    val p = pal()
    val now = LocalNow.current
    WText("Favourites", 15f, p.text, Modifier.testTag("phone-favourites"), weight = 700, lineHeight = 1.45f)
    Spacer(Modifier.height(4.dp))
    Column(Modifier.fillMaxWidth().hairline(p.border, top = true)) {
        for (page in favourites) FavouriteRow(page, relativeTime(page.updatedAt, now)) { actions.openPage(page.id) }
    }
    Spacer(Modifier.height(22.dp))
}

/** A favourite: a muted star, the title, when it was last edited (the web's `PageLink` with the star as its icon). */
@Composable
private fun FavouriteRow(page: PageMeta, edited: String, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier
            .fillMaxWidth()
            .height(44.dp)
            .hairline(p.border)
            .tappable(onClick)
            .testTag("favourite-row-${page.id}")
            .padding(start = 12.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) { LIcon(Ic.star, 16.dp, p.textMuted) }
        Spacer(Modifier.width(12.dp))
        WText(page.title.ifEmpty { "Untitled" }, 16f, p.text, Modifier.weight(1f))
        WText(edited, 12.5f, p.textMuted)
    }
}
