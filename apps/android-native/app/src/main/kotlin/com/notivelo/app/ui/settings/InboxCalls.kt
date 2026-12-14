package com.notivelo.app.ui.settings

import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.app.data.SessionStore
import com.notivelo.app.ui.notifications.InboxRules
import com.notivelo.app.ui.notifications.InboxState
import com.notivelo.app.ui.notifications.InboxTab
import com.notivelo.app.ui.notifications.MentionRules
import com.notivelo.app.ui.notifications.ReturnRules

/**
 * The inbox's calls (the bell), written onto the controller's state; the controller's overrides call these.
 * Also the return toast ([ReturnRules]: missed @mentions and, after 8 hours away, Catch up, merged into one): Android has no push,
 * so on sign-in and on return to the front it asks the core.
 */
internal class InboxCalls(
    private val c: AccountController,
    private val onSignedOut: () -> Unit,
    private val store: SessionStore,
    private val openLink: (String) -> Unit,
    private val clock: () -> Long = System::currentTimeMillis,
    private val calls: () -> CatchUpCalls? = { null },
) {
    private fun inbox(f: (InboxState) -> InboxState) = c.update { it.copy(inbox = f(it.inbox)) }

    private fun now(): String = java.time.Instant.now().toString()

    fun refreshUnread() {
        c.run("", { c.backend.unreadNotificationCount() }, onError = { e -> if (e is BackendError.SignedOut) onSignedOut() }) { n ->
            inbox { it.copy(unread = n) }
        }
    }

    /** Opens the panel on [tab] (Catch up: [scope] a notebook id for one notebook's changes, null for all). */
    fun open(tab: InboxTab = InboxTab.ForYou, scope: String? = null) {
        // Everything up to now has been seen on this device: no catch-up notice for it later.
        c.state.value.user?.id?.let { store.setMentionMarker(it, MentionRules.iso(java.time.Instant.now())) }
        val count = c.state.value.account.inbox.catchUp.count
        // A count that said "no Catch up" keeps the panel on For you; none yet lets the list answer for itself.
        val shown = if (tab == InboxTab.CatchUp && count != null && !com.notivelo.app.ui.notifications.CatchUpRules.tabShown(count)) InboxTab.ForYou else tab
        inbox { it.copy(open = true, loading = true, failed = false, mention = null, tab = shown) }
        calls()?.let { cu ->
            cu.refreshCount()
            if (shown == InboxTab.CatchUp) {
                val name = scope?.let { id -> c.state.value.tree?.let { t -> com.notivelo.app.data.TreeIndex(t).notebook(id)?.name } }
                cu.prepareScope(scope, name)
                cu.loadFeed(scope)
            }
        }
        c.run(
            "Could not load your notifications.",
            { c.backend.notifications(InboxRules.PAGE_SIZE, null) },
            onError = { e ->
                inbox { it.copy(loading = false, failed = true) }
                c.fail(e, "Could not load your notifications.")
            },
        ) { page ->
            inbox { it.copy(loading = false, items = page.items, unread = page.unread.toInt(), nextBefore = page.nextBefore) }
        }
    }

    fun close() {
        inbox { it.copy(open = false) }
    }

    fun showRead(on: Boolean) {
        inbox { it.copy(showRead = on) }
    }

    fun markRead(id: String) {
        val before = c.state.value.account.inbox
        val was = before.items.firstOrNull { it.id == id }
        if (was == null || was.isRead) return
        inbox { it.copy(items = InboxRules.markRead(it.items, id, now()), unread = maxOf(0, it.unread - 1)) }
        c.run(
            "",
            { c.backend.markNotificationRead(id) },
            onError = { e ->
                inbox { it.copy(items = before.items, unread = before.unread) }
                c.fail(e, "Could not mark it as read.")
            },
        ) { }
    }

    fun markAllRead() {
        val before = c.state.value.account.inbox
        if (before.unread == 0 && before.items.all { it.isRead }) return
        inbox { it.copy(items = InboxRules.markAll(it.items, now()), unread = 0) }
        c.run(
            "",
            { c.backend.markAllNotificationsRead() },
            onError = { e ->
                inbox { it.copy(items = before.items, unread = before.unread) }
                c.fail(e, "Could not mark them as read.")
            },
        ) { }
    }

    /** A row's Dismiss: gone from the list at once (an unread one off the badge), then removed on the server. */
    fun dismiss(id: String) {
        val before = c.state.value.account.inbox
        val was = before.items.firstOrNull { it.id == id } ?: return
        inbox { it.copy(items = InboxRules.dismiss(it.items, id), unread = if (was.isRead) it.unread else maxOf(0, it.unread - 1)) }
        c.run(
            "",
            { c.backend.dismissNotification(id) },
            onError = { e ->
                inbox { it.copy(items = before.items, unread = before.unread) }
                c.fail(e, "Could not dismiss it.")
            },
        ) { }
    }

    /** "Clear read": the read notifications leave the list at once (the unread count stays), then are removed on the server. */
    fun clearRead() {
        val before = c.state.value.account.inbox
        if (before.items.none { it.isRead }) return
        inbox { it.copy(items = InboxRules.clearRead(it.items)) }
        c.run(
            "",
            { c.backend.clearReadNotifications() },
            onError = { e ->
                inbox { it.copy(items = before.items) }
                c.fail(e, "Could not clear them.")
            },
        ) { }
    }

    fun loadMore() {
        val cursor = c.state.value.account.inbox.nextBefore ?: return
        if (c.state.value.account.inbox.loadingMore) return
        inbox { it.copy(loadingMore = true) }
        c.run(
            "Could not load more notifications.",
            { c.backend.notifications(InboxRules.PAGE_SIZE, cursor) },
            onError = { e ->
                inbox { it.copy(loadingMore = false) }
                c.fail(e, "Could not load more notifications.")
            },
        ) { page ->
            inbox { it.copy(loadingMore = false, items = InboxRules.append(it.items, page.items), unread = page.unread.toInt(), nextBefore = page.nextBefore) }
        }
    }

    private var lastCatchUp: Long? = null
    private var lastUser: String? = null

    /** Sign-in and every return to the front: the unread @mentions since this device's marker, at most once per [MentionRules.THROTTLE_MS]. */
    fun catchUp() {
        val s = c.state.value
        if (s.phase != Phase.SignedIn || s.offlineStart) return
        val me = s.user?.id ?: return
        val now = clock()
        if (me == lastUser && !MentionRules.shouldCheck(lastCatchUp, now)) return
        lastUser = me
        lastCatchUp = now
        val seenAfter = MentionRules.seenAfter(store.mentionMarker(me), java.time.Instant.now())
        // The time away counts once: a later check in the same visit asks with none (mentions only).
        val away = ReturnRules.awaySecs(store.leftAt, now)
        store.leftAt = null
        calls()?.refreshCount()
        c.run("", { c.backend.catchUpReturnSummary(away, seenAfter) }, onError = { e -> if (e is BackendError.SignedOut) onSignedOut() }) { r ->
            if (r == null || c.state.value.user?.id != me) return@run
            val m = r.mention
            if (m != null) store.setMentionMarker(me, m.createdAt)
            inbox { it.copy(unread = m?.unread?.toInt() ?: it.unread, mention = ReturnRules.notice(r, it.open)) }
        }
    }

    /** The app went to the background now. */
    fun appLeft() {
        store.leftAt = clock()
    }

    /** "Don't show again": the summary setting off, the toast gone. */
    fun toastOff() {
        inbox { it.copy(mention = null) }
        calls()?.saveSettings(com.notivelo.core.CatchUpSettingsChange(toast = false))
    }

    fun dismissMention() {
        inbox { it.copy(mention = null) }
    }

    /** The toast's Open: one mention is marked read and opened; else the panel on the summary's tab. */
    fun openMention() {
        val m = c.state.value.account.inbox.mention ?: return
        inbox { it.copy(mention = null) }
        when (val o = ReturnRules.open(m)) {
            is ReturnRules.Open.Panel -> open(o.tab)
            is ReturnRules.Open.Mention -> {
                inbox { it.copy(items = InboxRules.markRead(it.items, o.notificationId, now()), unread = maxOf(0, it.unread - 1)) }
                c.run("", { c.backend.markNotificationRead(o.notificationId) }, onError = { e -> if (e is BackendError.SignedOut) onSignedOut() else refreshUnread() }) { }
                openLink(o.link)
            }
        }
    }
}
