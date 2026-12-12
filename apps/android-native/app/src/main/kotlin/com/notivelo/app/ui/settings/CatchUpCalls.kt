package com.notivelo.app.ui.settings

import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.notifications.CatchUpRules
import com.notivelo.app.ui.notifications.CatchUpState
import com.notivelo.app.ui.notifications.InboxTab
import com.notivelo.core.CatchUpSettingsChange
import com.notivelo.core.FollowLevel

/**
 * Catch up's calls (crates/nv-core/src/catch_up_feed.rs), written onto [com.notivelo.app.ui.notifications.InboxState.catchUp].
 * Quiet by design: a failed count or seen call says nothing; only what the user asked for (mark read, a level, a setting) can tell.
 */
internal class CatchUpCalls(private val c: AccountController, private val onSignedOut: () -> Unit) {
    private fun cu(f: (CatchUpState) -> CatchUpState) = c.update { it.copy(inbox = it.inbox.copy(catchUp = f(it.inbox.catchUp))) }

    private fun state() = c.state.value.account.inbox.catchUp

    private fun quiet(e: Exception) {
        if (e is BackendError.SignedOut) onSignedOut()
    }

    /** The tab's count (on focus, every 5 minutes, when the panel opens). Turned off or unsupported: the tab goes, For you shows. */
    fun refreshCount() {
        c.run("", { c.backend.catchUpCount() }, onError = ::quiet) { n ->
            cu { it.copy(count = n) }
            c.update { a -> a.copy(inbox = a.inbox.copy(tab = CatchUpRules.tab(a.inbox.tab, n))) }
        }
    }

    fun showTab(tab: InboxTab) {
        c.update { it.copy(inbox = it.inbox.copy(tab = CatchUpRules.tab(tab, it.inbox.catchUp.count))) }
        if (tab == InboxTab.CatchUp) loadFeed(state().scope)
    }

    /** The list from the top ([scope]: one notebook's only). */
    fun loadFeed(scope: String?) {
        cu { it.copy(loading = true, failed = false, scope = scope, scopeName = if (scope == it.scope) it.scopeName else null) }
        c.run("", { c.backend.catchUpFeed(null, scope) }, onError = { e ->
            quiet(e)
            cu { it.copy(loading = false, failed = true) }
        }) { feed ->
            if (state().scope != scope) return@run
            cu { it.copy(loading = false, feed = feed, scopeName = CatchUpRules.scopeName(feed, scope, it.scopeName)) }
            // The server turned it off (or has none): back to For you.
            if (!feed.supported || !feed.enabled) {
                cu { it.copy(count = it.count?.copy(enabled = feed.enabled, supported = feed.supported)) }
                c.update { a -> a.copy(inbox = a.inbox.copy(tab = InboxTab.ForYou)) }
            }
        }
    }

    /** Opens the panel on Catch up: [scope] a notebook ("Catch up on this notebook") or the whole list; its name for the head. */
    fun prepareScope(scope: String?, name: String?) {
        cu { it.copy(scope = scope, scopeName = name) }
    }

    fun loadMore() {
        val s = state()
        val cursor = s.feed?.nextCursor ?: return
        if (s.loadingMore) return
        cu { it.copy(loadingMore = true) }
        c.run("Could not load more.", { c.backend.catchUpFeed(cursor, s.scope) }, onError = { e ->
            cu { it.copy(loadingMore = false) }
            c.fail(e, "Could not load more.")
        }) { more ->
            cu { st -> st.copy(loadingMore = false, feed = st.feed?.let { CatchUpRules.append(it, more) } ?: more) }
        }
    }

    /** Mark read ("all", a notebook id, a page id) up to the list's time: off the list at once, the count follows. Queued offline. */
    fun markRead(scope: String) {
        val feed = state().feed ?: return
        val before = feed
        cu { it.copy(feed = CatchUpRules.drop(feed, scope)) }
        c.run("", { c.backend.catchUpMarkRead(scope, feed.generatedAt) }, onError = { e ->
            cu { it.copy(feed = before) }
            c.fail(e, "Could not mark it as read.")
        }) { refreshCount() }
    }

    /** The open page has been in front for 3 seconds (only when the last count said Catch up is on). */
    fun pageSeen(pageId: String) {
        if (!CatchUpRules.tabShown(state().count)) return
        cu { it.copy(feed = it.feed?.let { f -> CatchUpRules.drop(f, pageId) }) }
        c.run("", { c.backend.catchUpPageSeen(pageId) }, onError = ::quiet) { }
    }

    fun loadFollow() {
        c.run("", { c.backend.followLevels() }, onError = ::quiet) { f -> cu { it.copy(follow = f) } }
    }

    fun openFollow(notebookId: String?) {
        cu { it.copy(followFor = notebookId) }
        if (notebookId != null) loadFollow()
    }

    fun setFollow(id: String, level: FollowLevel) {
        val before = state().follow
        cu { it.copy(follow = CatchUpRules.withLevel(it.follow, id, level)) }
        c.run("", { c.backend.setFollowLevel(id, level) }, onError = { e ->
            cu { it.copy(follow = before) }
            c.fail(e, "Could not change how you follow it.")
        }) { saved -> cu { it.copy(follow = CatchUpRules.withLevel(it.follow, saved.id, saved.level)) } }
    }

    fun loadSettings() {
        c.run("", { c.backend.catchUpSettings() }, onError = ::quiet) { s -> cu { it.copy(settings = s) } }
        loadFollow()
    }

    /** A setting changed: shown at once, replaced by the answer; Catch up or its summary turned off take the tab / toast away. */
    fun saveSettings(change: CatchUpSettingsChange) {
        val before = state().settings
        if (before != null) {
            cu {
                it.copy(
                    settings = before.copy(
                        catchUp = change.catchUp ?: before.catchUp,
                        toast = change.toast ?: before.toast,
                        pushMentions = change.pushMentions ?: before.pushMentions,
                        pushFollowed = change.pushFollowed ?: before.pushFollowed,
                    ),
                )
            }
        }
        if (change.catchUp == false) {
            cu { it.copy(count = it.count?.copy(enabled = false, toast = false), feed = null) }
            c.update { a -> a.copy(inbox = a.inbox.copy(tab = InboxTab.ForYou)) }
        }
        c.run("", { c.backend.updateCatchUpSettings(change) }, onError = { e ->
            cu { it.copy(settings = before) }
            refreshCount()
            c.fail(e, "Could not save the setting.")
        }) { s ->
            cu { it.copy(settings = s) }
            refreshCount()
        }
    }
}
