package com.notivelo.app.ui.settings

import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.notifications.InboxRules
import com.notivelo.app.ui.notifications.InboxState

/** The inbox's calls (the bell), written onto the controller's state; the controller's overrides call these. */
internal class InboxCalls(private val c: AccountController, private val onSignedOut: () -> Unit) {
    private fun inbox(f: (InboxState) -> InboxState) = c.update { it.copy(inbox = f(it.inbox)) }

    private fun now(): String = java.time.Instant.now().toString()

    fun refreshUnread() {
        c.run("", { c.backend.unreadNotificationCount() }, onError = { e -> if (e is BackendError.SignedOut) onSignedOut() }) { n ->
            inbox { it.copy(unread = n) }
        }
    }

    fun open() {
        inbox { it.copy(open = true, loading = true, failed = false) }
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
}
