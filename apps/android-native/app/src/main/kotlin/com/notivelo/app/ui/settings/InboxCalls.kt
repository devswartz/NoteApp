package com.notivelo.app.ui.settings

import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.app.data.SessionStore
import com.notivelo.app.ui.notifications.InboxRules
import com.notivelo.app.ui.notifications.InboxState
import com.notivelo.app.ui.notifications.MentionRules

/**
 * The inbox's calls (the bell), written onto the controller's state; the controller's overrides call these.
 * Also the missed-@mention catch-up ([MentionRules]): Android has no push, so on sign-in and on return to the front it asks the core.
 */
internal class InboxCalls(
    private val c: AccountController,
    private val onSignedOut: () -> Unit,
    private val store: SessionStore,
    private val openLink: (String) -> Unit,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private fun inbox(f: (InboxState) -> InboxState) = c.update { it.copy(inbox = f(it.inbox)) }

    private fun now(): String = java.time.Instant.now().toString()

    fun refreshUnread() {
        c.run("", { c.backend.unreadNotificationCount() }, onError = { e -> if (e is BackendError.SignedOut) onSignedOut() }) { n ->
            inbox { it.copy(unread = n) }
        }
    }

    fun open() {
        // Everything up to now has been seen on this device: no catch-up notice for it later.
        c.state.value.user?.id?.let { store.setMentionMarker(it, MentionRules.iso(java.time.Instant.now())) }
        inbox { it.copy(open = true, loading = true, failed = false, mention = null) }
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
        c.run("", { c.backend.mentionCatchUp(seenAfter) }, onError = { e -> if (e is BackendError.SignedOut) onSignedOut() }) { r ->
            if (r == null || c.state.value.user?.id != me) return@run
            store.setMentionMarker(me, r.createdAt)
            val notice = MentionRules.notice(r.count.toInt(), r.notificationId, r.title, r.pageTitle, r.link, r.pageId)
            inbox { it.copy(unread = r.unread.toInt(), mention = if (it.open) null else notice) }
        }
    }

    fun dismissMention() {
        inbox { it.copy(mention = null) }
    }

    /** The notice's Open: one mention is marked read and opened; several open the inbox. */
    fun openMention() {
        val m = c.state.value.account.inbox.mention ?: return
        inbox { it.copy(mention = null) }
        if (m.count > 1 || m.link == null) {
            open()
            return
        }
        inbox { it.copy(items = InboxRules.markRead(it.items, m.notificationId, now()), unread = maxOf(0, it.unread - 1)) }
        c.run("", { c.backend.markNotificationRead(m.notificationId) }, onError = { e -> if (e is BackendError.SignedOut) onSignedOut() else refreshUnread() }) { }
        openLink(m.link)
    }
}
