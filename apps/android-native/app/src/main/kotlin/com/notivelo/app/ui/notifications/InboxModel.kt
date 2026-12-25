package com.notivelo.app.ui.notifications

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.compositionLocalOf
import com.notivelo.core.AppNotification

/** The notification inbox behind the bell: the newest page of notifications, the unread count of the whole inbox, and what is loading. */
@Immutable
data class InboxState(
    val open: Boolean = false,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val items: List<AppNotification> = emptyList(),
    /** Unread in the whole inbox (the bell's badge), not only in [items]. */
    val unread: Int = 0,
    /** The cursor for the next older page; none when everything is loaded. */
    val nextBefore: String? = null,
    val loadingMore: Boolean = false,
    /** For you lists read notifications too ("Show read (N)"); off by default, for this session only. */
    val showRead: Boolean = false,
    /** The return toast (mentions and Catch up merged, [ReturnRules]), until opened or closed. */
    val mention: MentionNotice? = null,
    /** The panel's tab; Catch up only while [CatchUpRules.tabShown]. */
    val tab: InboxTab = InboxTab.ForYou,
    /** The Catch up tab: its count, list, follow levels. */
    val catchUp: CatchUpState = CatchUpState(),
)

/** What the bell shows and does, read from the shells' call sites through [LocalInbox] (they have no access to the account state). */
@Immutable
class InboxLocal(val unread: Int, val open: () -> Unit)

val LocalInbox = compositionLocalOf { InboxLocal(0) {} }

/** Where tapping a notification goes. */
sealed class InboxTarget {
    class Page(val id: String) : InboxTarget()
    class Task(val id: String) : InboxTarget()
    /** An access request (kind `access_request`): its dialog, to approve or decline, or to see where it stands. */
    class Request(val id: String) : InboxTarget()
    object None : InboxTarget()
}

object InboxRules {
    val PAGE_SIZE: UInt = 30u

    /** The badge's text: nothing for none, 99+ above 99. */
    fun badge(unread: Int): String? = when {
        unread <= 0 -> null
        unread > 99 -> "99+"
        else -> unread.toString()
    }

    /** The content description of the bell. */
    fun label(unread: Int): String = if (unread > 0) "Notifications, $unread unread" else "Notifications"

    /** [items] with [id] read, as the server will have it. */
    fun markRead(items: List<AppNotification>, id: String, readAt: String): List<AppNotification> =
        items.map { if (it.id == id && !it.isRead) it.copy(isRead = true, readAt = readAt) else it }

    fun markAll(items: List<AppNotification>, readAt: String): List<AppNotification> =
        items.map { if (it.isRead) it else it.copy(isRead = true, readAt = readAt) }

    /** [items] without [id] (the row's Dismiss). */
    fun dismiss(items: List<AppNotification>, id: String): List<AppNotification> = items.filter { it.id != id }

    /** [items] without the read ones ("Clear read"). */
    fun clearRead(items: List<AppNotification>): List<AppNotification> = items.filter { !it.isRead }

    /** What For you lists: the unread ones, or everything with [showRead] ("clear" is mark read; read ones are hidden). */
    fun visible(items: List<AppNotification>, showRead: Boolean): List<AppNotification> =
        if (showRead) items else items.filter { !it.isRead }

    /** The read notifications loaded, the N of "Show read (N)". */
    fun readCount(items: List<AppNotification>): Int = items.count { it.isRead }

    /** The "Show read (N)" / "Hide read" button: shown while it is on, or while something read is loaded. */
    fun showReadButton(items: List<AppNotification>, showRead: Boolean): Boolean = showRead || readCount(items) > 0

    /** Older items appended to the ones shown; any already there are dropped. */
    fun append(items: List<AppNotification>, more: List<AppNotification>): List<AppNotification> {
        val have = items.map { it.id }.toSet()
        return items + more.filter { it.id !in have }
    }

    /** The page the notification is about, else its task, else nothing (it only marks as read). */
    fun target(n: AppNotification): InboxTarget {
        val page = n.pageId
        val task = n.taskId
        val request = com.notivelo.app.ui.share.AccessRequestRules.requestId(n.kind, n.link)
        return when {
            request != null -> InboxTarget.Request(request)
            page != null -> InboxTarget.Page(page)
            task != null -> InboxTarget.Task(task)
            else -> InboxTarget.None
        }
    }
}
