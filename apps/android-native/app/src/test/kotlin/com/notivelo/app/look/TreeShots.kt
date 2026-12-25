package com.notivelo.app.look

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.android.resources.Density
import com.notivelo.app.data.AppState
import com.notivelo.app.data.NoActions
import com.notivelo.app.data.Phase
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.TreeMetrics
import com.notivelo.app.ui.pages.FavouritesAndRecent
import com.notivelo.app.ui.pages.MenuCardBox
import com.notivelo.app.ui.pages.NoPagesActions
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.PagesState
import com.notivelo.app.ui.pages.TreeDialog
import com.notivelo.app.ui.pages.TreeMenuItems
import com.notivelo.core.Notebook
import com.notivelo.core.PageMeta
import com.notivelo.core.Section
import com.notivelo.core.Tree
import org.junit.Rule
import org.junit.Test
import com.notivelo.app.ui.pages.TreeRules

/** The tree menus and the sidebar's Favourites / Recent groups, drawn on their own (no reference states: collect-shots.py leaves them out of the pairs). */
class TreeShots {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5.copy(screenWidth = 780, screenHeight = 760, xdpi = 320, ydpi = 320, density = Density.XHIGH, softButtons = false),
        theme = "android:Theme.Material.Light.NoActionBar",
    )

    private val tree = Tree(
        notebooks = listOf(Notebook("n1", "Product", "#6366f1", "shared", 0.0)),
        sections = listOf(
            Section("s1", "n1", null, "Roadmap", "#ec4899", 0.0),
            Section("s2", "n1", "s1", "Q4", "#22c55e", 0.0),
        ),
        pages = listOf(
            PageMeta("p1", "s1", "Weekly sync", "📝", 0.0, "2026-12-01T10:00:00Z", false),
            PageMeta("p2", "s1", "Q4 roadmap", null, 1.0, "2026-11-30T10:00:00Z", false),
            PageMeta("p3", "s2", "Secrets", null, 0.0, "2026-11-29T10:00:00Z", true),
        ),
    )
    private val index = TreeIndex(tree)

    @Composable
    private fun Frame(content: @Composable () -> Unit) {
        NotiveloTheme(ThemeMode.Light) { Box(Modifier.background(pal().bg).padding(16.dp)) { content() } }
    }

    private fun menu(kind: NodeKind, id: String, phone: Boolean) = paparazzi.snapshot {
        Frame {
            MenuCardBox(TreeRules.nameOf(index, kind, id), phone) {
                TreeMenuItems(TreeDialog.Menu(kind, id), index, NoPagesActions, "p1", false)
            }
        }
    }

    @Test fun menu_page() = menu(NodeKind.Page, "p1", false)
    @Test fun menu_page_locked() = menu(NodeKind.Page, "p3", false)
    @Test fun menu_section() = menu(NodeKind.Section, "s1", false)
    @Test fun menu_notebook() = menu(NodeKind.Notebook, "n1", false)

    @Test fun favourites_and_recent() = paparazzi.snapshot {
        val state = AppState(phase = Phase.SignedIn, workspaceId = "w1", tree = tree, pageId = "p2", recentPages = listOf("p3"), pages = PagesState(favourites = listOf("p1")))
        Frame {
            Column(Modifier.width(217.dp)) {
                FavouritesAndRecent(state, index, NoActions, TreeMetrics.Tablet, startOpen = true) {}
            }
        }
    }
}
