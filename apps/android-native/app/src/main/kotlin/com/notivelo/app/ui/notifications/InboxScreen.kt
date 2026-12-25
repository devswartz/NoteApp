package com.notivelo.app.ui.notifications

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.width
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import com.notivelo.app.R
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.initialsColor
import com.notivelo.app.look.initialsOf
import com.notivelo.app.look.pal
import com.notivelo.app.look.parseHex
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.tappable
import com.notivelo.core.AppNotification
import kotlinx.coroutines.delay
import java.time.Instant

/** The unread count is asked for again this often while the app is open. */
private const val POLL_MS = 60_000L

/** The bell: a [size] touch target with the icon and the red unread badge (`.bell-badge`); a tap opens the inbox. */
@Composable
fun BellButton(size: Int, icon: Int, modifier: Modifier = Modifier) {
    val p = pal()
    val inbox = LocalInbox.current
    val badge = InboxRules.badge(inbox.unread)
    Box(
        modifier.size(size.dp).tappable(inbox.open).semantics { contentDescription = InboxRules.label(inbox.unread) }.testTag("rail-bell"),
        contentAlignment = Alignment.Center,
    ) {
        LIcon(icon, 20.dp, p.text2)
        if (badge != null) {
            val shape = RoundedCornerShape(8.dp)
            Box(
                Modifier
                    .align(Alignment.Center)
                    .offset(x = 8.dp, y = (-9).dp)
                    .background(p.bg, shape)
                    .padding(2.dp)
                    .background(Color(0xFFEF4444), shape)
                    .widthIn(min = 16.dp)
                    .padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                WText(badge, 10f, Color.White, weight = 600, lineHeight = 1.5f)
            }
        }
    }
}

/** Asks for the unread count now and every minute while signed in (not in the look scenes), and shows the inbox when it is open. */
@Composable
fun InboxHost(state: AppState, actions: ShellActions) {
    if (!state.preview) {
        LaunchedEffect(state.user?.id) {
            var waited = 0L
            while (true) {
                actions.account.refreshUnread()
                // Catch up's quiet count every 5 minutes (and on every return to the front, InboxCalls.catchUp).
                if (waited >= CatchUpRules.COUNT_POLL_MS) {
                    waited = 0L
                    actions.account.refreshCatchUpCount()
                }
                delay(POLL_MS)
                waited += POLL_MS
            }
        }
    }
    if (state.account.inbox.open) InboxPanel(state, actions)
    CatchUpSeen(state, actions)
    FollowHost(state, actions)
}

/** A page open on the Notes tab with the app in front for 3 s leaves Catch up (only while the last count said Catch up is on). */
@Composable
private fun CatchUpSeen(state: AppState, actions: ShellActions) {
    if (state.preview) return
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    val life by lifecycle.currentStateFlow.collectAsState()
    val foreground = life.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)
    val visible = state.tab == com.notivelo.app.data.Tab.Notes && state.settings == null
    val pageId = state.pageId
    val allowed = CatchUpRules.seenAllowed(pageId, visible, foreground, state.account.inbox.catchUp.count)
    LaunchedEffect(pageId, allowed) {
        if (allowed && pageId != null) {
            delay(CatchUpRules.SEEN_MS)
            actions.account.catchUpPageSeen(pageId)
        }
    }
}

/** The inbox popover (`.inbox-pop`: 380 wide, radius 12): a head with "Mark all read", then the notifications. Under the top bar on a phone, beside the rail on a tablet. */
@Composable
private fun InboxPanel(state: AppState, actions: ShellActions) {
    val phone = LocalPhone.current
    val density = LocalDensity.current
    val top = with(density) { WindowInsets.statusBars.getTop(density) } + with(density) { 48.dp.roundToPx() }
    val gap = with(density) { 8.dp.roundToPx() }
    Popup(
        alignment = if (phone) Alignment.TopCenter else Alignment.BottomStart,
        offset = if (phone) IntOffset(0, top) else IntOffset(with(density) { 64.dp.roundToPx() } + gap, -with(density) { 96.dp.roundToPx() }),
        onDismissRequest = actions.account::closeInbox,
        properties = PopupProperties(focusable = true),
    ) {
        InboxCard(state, actions, Modifier.padding(horizontal = 12.dp).widthIn(max = 380.dp).fillMaxWidth())
    }
}

/**
 * The popover's card: the head ("Notifications", Mark all read for the tab shown), the For you | Catch up tabs when Catch up
 * is on (the Catch up count quiet and grey, never red), then the tab's list. The look shots draw it on its own.
 */
@Composable
internal fun InboxCard(state: AppState, actions: ShellActions, modifier: Modifier = Modifier, now: Instant = Instant.now()) {
    val p = pal()
    val inbox = state.account.inbox
    val cu = inbox.catchUp
    val shape = RoundedCornerShape(12.dp)
    val tabs = CatchUpRules.tabShown(cu.count)
    val onCatchUp = tabs && inbox.tab == InboxTab.CatchUp
    Column(
        modifier
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape),
    ) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            WText("Notifications", 14f, p.text, Modifier.weight(1f), weight = 600)
            val canMarkAll = if (onCatchUp) CatchUpRules.canMarkAll(cu.feed) else inbox.unread > 0
            if (canMarkAll) {
                Row(
                    Modifier
                        .tappable { if (onCatchUp) actions.account.markCatchUpRead("all") else actions.account.markAllNotificationsRead() }
                        .padding(horizontal = 8.dp, vertical = 6.dp)
                        .testTag("inbox-mark-all"),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    LIcon(Ic.checkCheck, 14.dp, p.text2)
                    WText("Mark all read", 13f, p.text2, weight = 500, lineHeight = 1f)
                }
            }
            // "Clear read" (the web, Apple, Windows): removes the read notifications for good, on For you while any read one is loaded.
            if (!onCatchUp && inbox.items.any { it.isRead }) {
                WText(
                    stringResource(R.string.inbox_clearRead), 13f, p.text2,
                    Modifier
                        .tappable { actions.account.clearReadNotifications() }
                        .padding(horizontal = 8.dp, vertical = 6.dp)
                        .testTag("inbox-clear-read"),
                    weight = 500, lineHeight = 1f,
                )
            }
        }
        if (tabs) {
            InboxTabs(inbox.tab, CatchUpRules.tabCount(cu.count)) { actions.account.showInboxTab(it) }
        } else {
            Box(Modifier.fillMaxWidth().height(1.dp).background(p.border))
        }
        if (onCatchUp) CatchUpList(state, actions, now) else InboxList(state, actions)
    }
}

/** `.inbox-tabs`: For you | Catch up, 36 high, the active one in text colour over a 2 dp accent line, the rest muted; the count a neutral badge. */
@Composable
private fun InboxTabs(tab: InboxTab, count: String?, onPick: (InboxTab) -> Unit) {
    val p = pal()
    Box(Modifier.fillMaxWidth()) {
        Box(Modifier.align(Alignment.BottomStart).fillMaxWidth().height(1.dp).background(p.border))
        Row(Modifier.padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (t in InboxTab.values()) {
                val on = t == tab
                Column(Modifier.height(36.dp).width(IntrinsicSize.Max).tappable { onPick(t) }.testTag(if (t == InboxTab.ForYou) "inbox-tab-you" else "inbox-tab-catchup")) {
                    Row(
                        Modifier.weight(1f).padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        WText(if (t == InboxTab.ForYou) "For you" else "Catch up", 13f, if (on) p.text else p.textMuted, weight = 500, lineHeight = 1f)
                        if (t == InboxTab.CatchUp && count != null) {
                            Box(
                                Modifier.height(18.dp).widthIn(min = 18.dp).background(p.bgHover, RoundedCornerShape(9.dp)).padding(horizontal = 6.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                WText(count, 11f, p.text2, weight = 600, lineHeight = 1f)
                            }
                        }
                    }
                    Box(Modifier.fillMaxWidth().height(2.dp).background(if (on) p.accent else Color.Transparent))
                }
            }
        }
    }
}

@Composable
private fun InboxList(state: AppState, actions: ShellActions) {
    val p = pal()
    val inbox = state.account.inbox
    val now = Instant.now()
    when {
        inbox.loading && inbox.items.isEmpty() -> WText("Loading…", 13f, p.textMuted, Modifier.padding(16.dp, 16.dp))
        inbox.failed && inbox.items.isEmpty() -> Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            WText("Could not load your notifications.", 13f, p.textMuted, maxLines = 2)
            WText("Try again", 13f, p.accent, Modifier.tappable(actions.account::openInbox).padding(vertical = 6.dp), weight = 500)
        }
        inbox.items.isEmpty() -> WText(
            "You’re all caught up. Mentions, replies and shares show up here.",
            13f, p.textMuted, Modifier.padding(horizontal = 12.dp, vertical = 16.dp), lineHeight = 1.45f, maxLines = 3,
        )
        else -> LazyColumn(Modifier.heightIn(max = 460.dp).padding(4.dp)) {
            val shown = InboxRules.visible(inbox.items, inbox.showRead)
            if (shown.isEmpty()) {
                item(key = "caught-up") {
                    WText(
                        stringResource(R.string.inbox_all_caught_up), 13f, p.textMuted,
                        Modifier.padding(horizontal = 8.dp, vertical = 12.dp).testTag("inbox-caught-up"), lineHeight = 1.45f,
                    )
                }
            }
            items(shown, key = { it.id }) { n ->
                val open: () -> Unit = {
                    actions.account.markNotificationRead(n.id)
                    actions.account.closeInbox()
                    when (val t = InboxRules.target(n)) {
                        is InboxTarget.Page -> actions.openPage(t.id)
                        is InboxTarget.Task -> actions.openTask(t.id)
                        is InboxTarget.Request -> actions.account.openAccessRequest(t.id)
                        InboxTarget.None -> {}
                    }
                }
                val dismiss: () -> Unit = { actions.account.dismissNotification(n.id) }
                if (n.isRead) {
                    InboxRow(n, state, now, open, dismiss)
                } else {
                    // A swipe either way marks it read: with read ones hidden it leaves the list, else it springs back drawn read.
                    SwipeToRead(Modifier.testTag("inbox-row"), keep = inbox.showRead, onRead = { actions.account.markNotificationRead(n.id) }) {
                        InboxRow(n, state, now, open, dismiss)
                    }
                }
            }
            if (InboxRules.showReadButton(inbox.items, inbox.showRead)) {
                item(key = "show-read") {
                    WText(
                        if (inbox.showRead) stringResource(R.string.inbox_hide_read) else stringResource(R.string.inbox_show_read, InboxRules.readCount(inbox.items)),
                        12f, p.text2,
                        Modifier.tappable { actions.account.showReadNotifications(!inbox.showRead) }.padding(horizontal = 8.dp, vertical = 10.dp).testTag("inbox-show-read"),
                        weight = 500,
                    )
                }
            }
            if (inbox.nextBefore != null) {
                item {
                    WText(
                        if (inbox.loadingMore) "Loading…" else "Older notifications",
                        13f, p.accent, Modifier.fillMaxWidth().tappable(actions.account::loadMoreNotifications).padding(12.dp), weight = 500,
                    )
                }
            }
        }
    }
}

/** The glyph for a kind of notification (`ICON` in NotificationBell.tsx); a bell for the rest. */
private fun iconFor(kind: String): Int = when (kind) {
    "mention" -> Ic.atSign
    "comment" -> Ic.messageSquare
    "shared" -> Ic.link2
    "invite", "assigned" -> Ic.userPlus
    "reminder" -> Ic.clock
    "access_request" -> Ic.keyRound
    else -> Ic.bell
}

/**
 * A row that a swipe either way marks read (For you and Catch up): the row slides off a quiet strip with ✓✓ "Mark read".
 * [keep]: the row stays listed once read, so it springs back instead of leaving. Screen readers get "Mark read" as an action.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SwipeToRead(modifier: Modifier = Modifier, keep: Boolean = false, onRead: () -> Unit, content: @Composable () -> Unit) {
    val p = pal()
    val label = stringResource(R.string.inbox_swipe_mark_read)
    val swipe = rememberSwipeToDismissBoxState(
        confirmValueChange = { v ->
            if (v == SwipeToDismissBoxValue.Settled) {
                true
            } else {
                onRead()
                !keep
            }
        },
    )
    SwipeToDismissBox(
        swipe,
        modifier = modifier.semantics { customActions = listOf(CustomAccessibilityAction(label) { onRead(); true }) },
        backgroundContent = {
            val start = swipe.dismissDirection == SwipeToDismissBoxValue.StartToEnd
            Row(
                Modifier.fillMaxSize().background(p.bgHover, RoundedCornerShape(6.dp)).padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = if (start) Arrangement.Start else Arrangement.End,
            ) {
                LIcon(Ic.checkCheck, 14.dp, p.text2)
                Box(Modifier.width(6.dp))
                WText(label, 12f, p.text2, weight = 500, lineHeight = 1f)
            }
        },
    ) {
        Box(Modifier.background(p.bgElevated)) { content() }
    }
}

/** A For you row: avatar or kind icon, title, body, when, the unread dot; its × (Dismiss) at the top right, as Catch up's rows. */
@Composable
private fun InboxRow(n: AppNotification, state: AppState, now: Instant, onOpen: () -> Unit, onDismiss: () -> Unit) {
    val p = pal()
    val actor = state.members.firstOrNull { it.id == n.actorId }
    val dismissLabel = stringResource(R.string.inbox_dismiss)
    Box(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().tappable(onOpen).testTag("inbox-item-${n.id}").padding(start = 8.dp, top = 8.dp, bottom = 8.dp, end = 36.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (actor != null) {
                val color = parseHex(actor.color)
                Box(Modifier.size(28.dp).background(color, CircleShape), contentAlignment = Alignment.Center) {
                    WText(initialsOf(actor.name), 11.7f, initialsColor(color), weight = 600, lineHeight = 1f)
                }
            } else {
                Box(Modifier.size(28.dp).background(p.bgHover, CircleShape), contentAlignment = Alignment.Center) {
                    LIcon(iconFor(n.kind), 15.dp, p.text2)
                }
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                WText(n.title, 13f, p.text, weight = if (n.isRead) 400 else 600, lineHeight = 1.3f, maxLines = 2)
                if (n.body.isNotBlank()) WText(n.body, 12f, p.textMuted, lineHeight = 1.3f)
                WText(relativeTime(n.createdAt, now), 12f, p.textMuted, lineHeight = 1.3f)
            }
            if (!n.isRead) Box(Modifier.padding(top = 6.dp).size(8.dp).background(p.accent, CircleShape))
        }
        // Dismiss: the notification is removed for good (the web's ×); a swipe only marks it read.
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .padding(top = 4.dp, end = 2.dp)
                .size(32.dp)
                .tappable(onDismiss)
                .semantics { contentDescription = dismissLabel }
                .testTag("inbox-dismiss-${n.id}"),
            contentAlignment = Alignment.Center,
        ) {
            LIcon(Ic.x, 14.dp, p.textMuted.copy(alpha = 0.7f))
        }
    }
}
