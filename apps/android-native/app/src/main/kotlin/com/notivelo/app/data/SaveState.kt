package com.notivelo.app.data

/** The page bar's save state (`collabStatus` on the web, Apple's page status): what the connection and the unsent edits add up to. */
enum class SaveState(val label: String) {
    Saved("Saved"),
    Saving("Saving…"),
    Connecting("Connecting…"),
    Offline("Offline"),
    ;

    companion object {
        /** Synced with nothing waiting: Saved; synced with local edits the server has not confirmed: Saving; the rest follow the connection. */
        fun of(status: PageStatus, unsent: Int, appOffline: Boolean = false): SaveState = when (status) {
            PageStatus.Synced -> if (unsent > 0) Saving else Saved
            PageStatus.Offline, PageStatus.Ended, PageStatus.NoAccess -> Offline
            // Still connecting while the app knows the server is unreachable (an offline start, a sync that found it offline): Offline.
            PageStatus.Connecting -> if (appOffline) Offline else Connecting
        }

        /** How long to wait before asking the core again: soon while edits are unconfirmed, else lazily. */
        fun pollMillis(unsent: Int, busy: Boolean) = if (unsent > 0 || busy) 500L else 2000L
    }
}
