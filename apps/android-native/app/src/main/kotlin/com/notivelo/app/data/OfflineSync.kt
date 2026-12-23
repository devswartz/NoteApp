package com.notivelo.app.data

/**
 * Local-first sync (M7) decisions, kept pure for the JVM tests. The wiring (when to sync, the core calls) is in [AppViewModel];
 * the core's contract is docs/rewrite/status/notes/m7-uniffi.md.
 */
object OfflineSync {
    /** How often a session in front syncs while nothing else asks (there is no push nudge yet). */
    const val EVERY_MS = 45_000L

    /** How often the count of waiting changes is read again while offline or something waits. */
    const val PENDING_MS = 5_000L

    /** How long a session must stay offline before the pill shows (one failed sync is not an outage). */
    const val PILL_AFTER_MS = 30_000L

    /** The pill shows at once for an app opened offline; for a lost server only once it has been offline [PILL_AFTER_MS] ([longOffline]). */
    fun pillVisible(offlineStart: Boolean, syncOffline: Boolean, longOffline: Boolean): Boolean = offlineStart || (syncOffline && longOffline)

    /** Nodes made offline got the server's ids: the open page, section and notebook follow them. */
    fun remap(s: AppState, ids: Map<String, String>): AppState {
        if (ids.isEmpty()) return s
        fun m(id: String?) = id?.let { ids[it] ?: it }
        val page = m(s.pageId)
        return s.copy(
            pageId = page,
            sectionId = m(s.sectionId),
            notebookId = m(s.notebookId),
            phoneNotebookId = m(s.phoneNotebookId),
            // The open page's view keeps what it shows; the page is opened again under its new id.
            page = s.page?.let { if (it.pageId != page && page != null) it.copy(pageId = page) else it },
        )
    }

    /** The open page must close after a sync: it was removed, or locked while locked pages are not unlocked here. The toast to show, or null. */
    fun closeNotice(openPage: String?, r: SyncResult, unlocked: Boolean): String? = when {
        openPage == null -> null
        openPage in r.removedPages -> "This page was deleted."
        openPage in r.lockedPages && !unlocked -> "This page was locked."
        else -> null
    }

    /** What to say about changes the server refused (the core keeps them on this device, see its `refusedChanges`): the first reason. */
    fun refusedNotice(refused: List<String>): String? {
        val first = refused.firstOrNull() ?: return null
        val reason = first.substringAfter(": ", "").trim()
        val more = if (refused.size > 1) " (and ${refused.size - 1} more)" else ""
        val said = "A change could not be synced and is kept on this device"
        return if (reason.isEmpty()) "$said$more." else "$said: $reason$more"
    }

    /** Pages whose offline edits wait in the outbox and are not open (an open page sends its own). */
    fun pagesToFlush(r: SyncResult, openPage: String?): List<String> = r.queuedPages.filter { it != openPage }.distinct()

    /** The offline pill's words: the web's notice, with what waits to be sent. */
    fun pillText(waiting: Int): String = when {
        waiting <= 0 -> "Offline. Changes sync when you reconnect."
        waiting == 1 -> "Offline. 1 change waiting to sync."
        else -> "Offline. $waiting changes waiting to sync."
    }
}
