package com.notivelo.app.look

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.android.resources.Density
import com.notivelo.app.data.AppState
import com.notivelo.app.data.NoActions
import com.notivelo.app.data.Phase
import com.notivelo.app.ui.notifications.CatchUpState
import com.notivelo.app.ui.notifications.FollowItems
import com.notivelo.app.ui.notifications.InboxCard
import com.notivelo.app.ui.notifications.InboxState
import com.notivelo.app.ui.notifications.InboxTab
import com.notivelo.app.ui.notifications.MentionNotice
import com.notivelo.app.ui.notifications.MentionToast
import com.notivelo.app.ui.pages.MenuCardBox
import com.notivelo.app.ui.settings.AccountState
import com.notivelo.core.CatchUpCounts
import com.notivelo.core.CatchUpFeed
import com.notivelo.core.CatchUpGroup
import com.notivelo.core.CatchUpPageRow
import com.notivelo.core.CatchUpTabCount
import com.notivelo.core.FollowLevel
import org.junit.Rule
import org.junit.Test
import java.time.Instant

/**
 * Catch up (the bell's second tab) with fake data: the panel card on the Catch up tab, For you with the tabs, empty and offline,
 * the Follow menu and the return toast. No web reference yet (the web's Catch up is unreleased), so collect-shots.py puts them
 * under shots/catch-up/ and the side-by-sides show them alone; compare by eye with the web's CatchUpList.tsx / inbox.css.
 */
class CatchUpShots {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5.copy(screenWidth = 860, screenHeight = 1400, xdpi = 320, ydpi = 320, density = Density.XHIGH, softButtons = false),
        theme = "android:Theme.Material.Light.NoActionBar",
    )

    private val now = Instant.parse("2026-12-09T15:00:00Z")
    private val c = CatchUpCounts(0u, 0u, 0u, 0u, 0u, 0u, 0u)

    private fun row(id: String, title: String, who: String, at: String, counts: CatchUpCounts, summary: String, snippet: String?, locked: Boolean = false) =
        CatchUpPageRow(id, title, who, emptyList(), at, counts, summary, snippet, locked)

    private val feed = CatchUpFeed(
        supported = true, enabled = true, offline = false, generatedAt = "2026-12-09T15:00:00Z",
        groups = listOf(
            CatchUpGroup(
                "nb1", "Projects", "w1",
                listOf(
                    row("p1", "Roadmap", "Ann, Sam", "2026-12-09T13:00:00Z", c.copy(comments = 3u, edits = 2u), "3 comments · edited", "Ship it on Friday, then the store listing"),
                    row("p2", "Launch checklist", "Lee", "2026-12-09T09:30:00Z", c.copy(tasksDone = 2u, tasksAdded = 1u), "1 task added · 2 tasks done", "Call Sam about the screenshots"),
                ),
            ),
            CatchUpGroup(
                "nb2", "Team wiki", "w1",
                listOf(row("p3", "Onboarding", "Ann", "2026-12-08T17:00:00Z", c.copy(edits = 1u), "edited", null)),
            ),
            CatchUpGroup(
                null, "Shared with me", null,
                listOf(row("p4", "Budget 2027", "Jo", "2026-12-07T11:00:00Z", c.copy(replies = 1u, resolved = 1u), "1 reply · 1 resolved", "Moved to Q2", locked = true)),
            ),
        ),
        totalPages = 7u, nextCursor = "c1",
    )

    private val count = CatchUpTabCount(supported = true, enabled = true, toast = true, pages = 7u, changes = 14u, notebooks = 3u)

    private fun state(tab: InboxTab, cu: CatchUpState) = AppState(
        phase = Phase.SignedIn,
        preview = true,
        account = AccountState(inbox = InboxState(open = true, unread = 0, tab = tab, catchUp = cu)),
    )

    private fun card(s: AppState, mode: ThemeMode = ThemeMode.Light, phone: Boolean = true) = paparazzi.snapshot {
        NotiveloTheme(mode) {
            CompositionLocalProvider(LocalPhone provides phone) {
                Box(Modifier.background(pal().bg).padding(16.dp)) {
                    InboxCard(s, NoActions, Modifier.widthIn(max = 380.dp).fillMaxWidth(), now = now)
                }
            }
        }
    }

    @Test fun catch_up_tab() = card(state(InboxTab.CatchUp, CatchUpState(count = count, feed = feed)))
    @Test fun dark_catch_up_tab() = card(state(InboxTab.CatchUp, CatchUpState(count = count, feed = feed)), ThemeMode.Dark)
    @Test fun catch_up_empty() = card(state(InboxTab.CatchUp, CatchUpState(count = count.copy(pages = 0u), feed = feed.copy(groups = emptyList(), totalPages = 0u, nextCursor = null))))
    @Test fun catch_up_offline() = card(state(InboxTab.CatchUp, CatchUpState(count = count, feed = feed.copy(offline = true, nextCursor = null, totalPages = 4u))))
    @Test fun catch_up_one_notebook() = card(state(InboxTab.CatchUp, CatchUpState(count = count, feed = feed.copy(groups = feed.groups.take(1), nextCursor = null, totalPages = 2u), scope = "nb1", scopeName = "Projects")))
    @Test fun for_you_with_tabs() = card(state(InboxTab.ForYou, CatchUpState(count = count, feed = feed)))

    /** Today's server (no Catch up): exactly today's panel, no tabs. */
    @Test fun for_you_without_catch_up() = card(state(InboxTab.ForYou, CatchUpState(count = count.copy(supported = false, enabled = false, pages = 0u))))

    @Test fun follow_menu() = paparazzi.snapshot {
        NotiveloTheme(ThemeMode.Light) {
            Box(Modifier.background(pal().bg).padding(16.dp)) {
                MenuCardBox("Follow · Projects", phone = true) { FollowItems(FollowLevel.CATCH_UP, {}) {} }
            }
        }
    }

    @Test fun return_toast() = paparazzi.snapshot {
        NotiveloTheme(ThemeMode.Light) {
            Column(Modifier.background(pal().bg).padding(16.dp)) {
                MentionToast(MentionNotice("2 mentions · 14 changes in 3 notebooks", 2, "n1", null, openCatchUp = false, hasCatchUp = true), {}, {})
                Box(Modifier.padding(8.dp))
                MentionToast(MentionNotice("14 changes in 3 notebooks", 0, "", null, openCatchUp = true, hasCatchUp = true), {}, {})
                Box(Modifier.padding(8.dp))
                MentionToast(MentionNotice("You were mentioned in “Roadmap”", 1, "n1", "/page/p1"), {}, {})
            }
        }
    }
}
