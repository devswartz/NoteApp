package com.notivelo.app.ui.notifications

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable
import com.notivelo.core.CatchUpGroup
import com.notivelo.core.CatchUpPageRow
import java.time.Instant

/**
 * The bell's Catch up tab (the web's CatchUpList.tsx): others' changes grouped by notebook (small-caps head, ✓✓ or a long press
 * marks the notebook read), then page rows: the title, "who · 2h ago", the counts, the newest snippet; × marks the page read.
 */
@Composable
internal fun CatchUpList(state: AppState, actions: ShellActions, now: Instant) {
    val p = pal()
    val cu = state.account.inbox.catchUp
    val feed = cu.feed
    Column(Modifier.fillMaxWidth().testTag("catchup-list")) {
        if (feed?.offline == true) {
            WText("Catch up needs a connection", 12f, p.textMuted, Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 2.dp))
        }
        if (cu.scope != null) {
            Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                WText(cu.scopeName ?: "This notebook", 12f, p.textMuted, Modifier.weight(1f))
                WText("Show all", 12f, p.accent, Modifier.tappable { actions.account.openCatchUp(null) }.padding(vertical = 6.dp, horizontal = 4.dp), weight = 500)
            }
        }
        when {
            feed == null && cu.loading -> WText("Loading…", 13f, p.textMuted, Modifier.padding(16.dp, 16.dp))
            feed == null && cu.failed -> Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                WText("Could not load Catch up.", 13f, p.textMuted, maxLines = 2)
                WText("Try again", 13f, p.accent, Modifier.tappable { actions.account.showInboxTab(InboxTab.CatchUp) }.padding(vertical = 6.dp), weight = 500)
            }
            feed == null || feed.groups.isEmpty() -> WText(
                "You’re all caught up.", 13f, p.textMuted, Modifier.padding(horizontal = 12.dp, vertical = 16.dp).testTag("catchup-empty"), lineHeight = 1.45f,
            )
            else -> LazyColumn(Modifier.heightIn(max = 460.dp).padding(4.dp)) {
                for (g in feed.groups) {
                    item(key = "nb:" + CatchUpRules.groupKey(g)) {
                        GroupHead(g) { id -> actions.account.markCatchUpRead(id) }
                    }
                    items(g.pages, key = { "p:" + CatchUpRules.groupKey(g) + ":" + it.pageId }) { row ->
                        // A swipe either way marks the page read, like its ×.
                        SwipeToRead(onRead = { actions.account.markCatchUpRead(row.pageId) }) {
                            PageRow(
                                row, now,
                                onOpen = {
                                    actions.account.closeInbox()
                                    actions.openPage(row.pageId)
                                },
                                onRead = { actions.account.markCatchUpRead(row.pageId) },
                            )
                        }
                    }
                }
                val more = CatchUpRules.moreText(feed)
                if (more != null) {
                    item(key = "more") {
                        WText(
                            if (cu.loadingMore) "Loading…" else more,
                            13f, p.text2, Modifier.fillMaxWidth().tappable(actions.account::loadMoreCatchUp).padding(10.dp).testTag("catchup-more"),
                            weight = 500, align = androidx.compose.ui.text.style.TextAlign.Center,
                        )
                    }
                }
            }
        }
    }
}

/** `.catchup-nb`: the notebook's name in small caps, muted; ✓✓ (and a long press) marks the notebook read. Shared with me has neither. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun GroupHead(g: CatchUpGroup, onMarkRead: (String) -> Unit) {
    val p = pal()
    val haptics = LocalHapticFeedback.current
    val id = g.notebookId
    val source = remember { MutableInteractionSource() }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 26.dp)
            .then(
                if (id != null) {
                    Modifier.combinedClickable(interactionSource = source, indication = null, onClick = {}, onLongClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        onMarkRead(id)
                    }, onLongClickLabel = CatchUpRules.MARK_NOTEBOOK_READ)
                } else {
                    Modifier
                },
            )
            .padding(start = 8.dp, end = 4.dp, top = 4.dp)
            .testTag("catchup-nb"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        WText(g.title.uppercase(), 11f, p.textMuted, Modifier.weight(1f), weight = 600, tracking = 0.04f)
        if (id != null) {
            Box(
                Modifier.size(26.dp).tappable { onMarkRead(id) }.semantics { contentDescription = CatchUpRules.MARK_NOTEBOOK_READ }.testTag("catchup-nb-read"),
                contentAlignment = Alignment.Center,
            ) {
                LIcon(Ic.checkCheck, 14.dp, p.textMuted.copy(alpha = 0.7f))
            }
        }
    }
}

/** `.catchup-row`: title (a lock on a locked page), who · when, the counts, the snippet on one line; × at the top right. */
@Composable
private fun PageRow(row: CatchUpPageRow, now: Instant, onOpen: () -> Unit, onRead: () -> Unit) {
    val p = pal()
    Box(Modifier.fillMaxWidth().testTag("catchup-row")) {
        Column(
            Modifier.fillMaxWidth().tappable(onOpen).padding(start = 8.dp, top = 8.dp, bottom = 8.dp, end = 36.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (row.locked) LIcon(Ic.lock, 12.dp, p.text2)
                WText(row.title, 13f, p.text, weight = 600, lineHeight = 1.3f)
            }
            WText(CatchUpRules.whoLine(row.who, row.latestAt, now), 12f, p.textMuted, lineHeight = 1.3f)
            if (row.summary.isNotBlank()) WText(row.summary, 12f, p.text2, lineHeight = 1.3f)
            row.snippet?.takeIf { it.isNotBlank() }?.let { WText(it, 12f, p.textMuted, lineHeight = 1.3f, maxLines = 1) }
        }
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .padding(top = 4.dp, end = 2.dp)
                .size(32.dp)
                .tappable(onRead)
                .semantics { contentDescription = CatchUpRules.MARK_PAGE_READ }
                .testTag("catchup-x"),
            contentAlignment = Alignment.Center,
        ) {
            LIcon(Ic.x, 14.dp, p.textMuted.copy(alpha = 0.7f))
        }
    }
}
