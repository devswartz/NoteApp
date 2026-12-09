package com.notivelo.app.ui.notifications

import androidx.compose.runtime.Immutable
import com.notivelo.app.ui.relativeTime
import com.notivelo.core.BellTab
import com.notivelo.core.CatchUpFeed
import com.notivelo.core.CatchUpGroup
import com.notivelo.core.CatchUpSettings
import com.notivelo.core.CatchUpTabCount
import com.notivelo.core.FollowLevel
import com.notivelo.core.FollowLevels
import com.notivelo.core.ReturnSummary
import java.time.Instant

/** The bell panel's tabs: For you (today's inbox, the only thing the badges count) and Catch up (others' changes). */
enum class InboxTab { ForYou, CatchUp }

/**
 * Catch up (crates/nv-core/src/catch_up_feed.rs, the web's CatchUpList.tsx): the last count (the tab's quiet grey number and
 * whether Catch up shows at all), the list, the follow levels (Follow menu, Settings) and the Catch up settings.
 */
@Immutable
data class CatchUpState(
    /** The last count asked for; null until one came back. Unsupported or turned off: no tab, no Follow menu, no seen calls. */
    val count: CatchUpTabCount? = null,
    val feed: CatchUpFeed? = null,
    /** "Catch up on this notebook": the list is that notebook's only ([scopeName] in its head, with Show all). */
    val scope: String? = null,
    val scopeName: String? = null,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val loadingMore: Boolean = false,
    val follow: FollowLevels? = null,
    /** The notebook whose Follow dialog is open. */
    val followFor: String? = null,
    /** Settings → Notifications → Catch up; null until read. */
    val settings: CatchUpSettings? = null,
)

/** The pure rules of the Catch up tab (CatchUpRulesTest). */
object CatchUpRules {
    /** A page counts as seen after this long open with the app in front. */
    const val SEEN_MS = 3_000L

    /** Words the screens and screen readers use (as InboxRules.label; the web's `inbox.catchUp`, `catchup.markNotebookRead`, `catchup.markPageRead`). */
    const val TITLE = "Catch up"
    const val MARK_NOTEBOOK_READ = "Mark notebook read"
    const val MARK_PAGE_READ = "Mark read"

    /** The tab's count is asked for again this often (and on every return to the front). */
    const val COUNT_POLL_MS = 5 * 60_000L

    /** The tab (and the Follow menu, the seen calls) only when the server has Catch up and it is on. */
    fun tabShown(count: CatchUpTabCount?): Boolean = count != null && count.supported && count.enabled

    /** The quiet grey count on the tab (never red, never in the bell): nothing for none, 99+ above 99. */
    fun tabCount(count: CatchUpTabCount?): String? {
        if (!tabShown(count)) return null
        val n = count!!.pages.toInt()
        return when {
            n <= 0 -> null
            n > 99 -> "99+"
            else -> n.toString()
        }
    }

    /** The tab to show: Catch up falls back to For you once the tab is gone. */
    fun tab(wanted: InboxTab, count: CatchUpTabCount?): InboxTab = if (wanted == InboxTab.CatchUp && !tabShown(count)) InboxTab.ForYou else wanted

    /** Whether the open page should be reported seen: a page shown on the Notes tab, the app in front, Catch up on. */
    fun seenAllowed(pageId: String?, pageVisible: Boolean, foreground: Boolean, count: CatchUpTabCount?): Boolean =
        pageId != null && pageVisible && foreground && tabShown(count)

    /** "Ann, Sam · 2h ago" (the time alone when nobody is named). */
    fun whoLine(who: String, latestAt: String, now: Instant): String {
        val ago = relativeTime(latestAt, now)
        return when {
            who.isBlank() -> ago
            ago.isBlank() -> who
            else -> "$who · $ago"
        }
    }

    fun shownPages(feed: CatchUpFeed?): Int = feed?.groups?.sumOf { it.pages.size } ?: 0

    /** "+N more pages" under the list while there is a next page; null when everything is shown. */
    fun moreText(feed: CatchUpFeed?): String? {
        if (feed?.nextCursor == null) return null
        val left = feed.totalPages.toInt() - shownPages(feed)
        return when {
            left == 1 -> "+1 more page"
            left > 1 -> "+$left more pages"
            else -> "More pages"
        }
    }

    /** "Mark all read" in the head of the Catch up tab: only with something listed. */
    fun canMarkAll(feed: CatchUpFeed?): Boolean = shownPages(feed) > 0

    /** The list without what was just marked read ([scope]: "all", a notebook id or a page id), as the next answer will have it. */
    fun drop(feed: CatchUpFeed, scope: String): CatchUpFeed {
        val groups = if (scope == "all") {
            emptyList()
        } else {
            feed.groups
                .filter { it.notebookId != scope }
                .map { g -> g.copy(pages = g.pages.filter { it.pageId != scope }) }
                .filter { it.pages.isNotEmpty() }
        }
        val removed = shownPages(feed) - groups.sumOf { it.pages.size }
        return feed.copy(groups = groups, totalPages = maxOf(0, feed.totalPages.toInt() - removed).toUInt())
    }

    /** The next page of the list appended: a notebook already shown takes its further pages, a page already shown is not repeated. */
    fun append(feed: CatchUpFeed, more: CatchUpFeed): CatchUpFeed {
        val have = feed.groups.flatMap { g -> g.pages.map { it.pageId } }.toMutableSet()
        val groups = feed.groups.toMutableList()
        for (g in more.groups) {
            val pages = g.pages.filter { have.add(it.pageId) }
            if (pages.isEmpty()) continue
            val i = groups.indexOfFirst { it.notebookId == g.notebookId && it.title == g.title }
            if (i >= 0) groups[i] = groups[i].copy(pages = groups[i].pages + pages) else groups += g.copy(pages = pages)
        }
        return feed.copy(groups = groups, totalPages = more.totalPages, nextCursor = more.nextCursor, offline = more.offline)
    }

    /** The name in the head of a list scoped to one notebook. */
    fun scopeName(feed: CatchUpFeed?, scope: String?, fallback: String?): String? =
        scope?.let { s -> feed?.groups?.firstOrNull { it.notebookId == s }?.title ?: fallback }

    /** A notebook's level for its Follow menu, or null: hidden (Catch up off or unsupported, or a notebook only you can see). */
    fun followLevel(count: CatchUpTabCount?, follow: FollowLevels?, notebookId: String): FollowLevel? {
        if (!tabShown(count) || follow == null || !follow.supported) return null
        return follow.items.firstOrNull { it.id == notebookId && !it.isPage }?.level
    }

    fun levelLabel(level: FollowLevel): String = when (level) {
        FollowLevel.ALL -> "All activity"
        FollowLevel.CATCH_UP -> "Catch-up only"
        FollowLevel.MUTED -> "Muted"
    }

    fun levelNote(level: FollowLevel): String = when (level) {
        FollowLevel.ALL -> "Catch up, plus a notification when someone edits"
        FollowLevel.CATCH_UP -> "Changes collect quietly in Catch up"
        FollowLevel.MUTED -> "Nothing from this notebook, except things for you"
    }

    val levels = listOf(FollowLevel.ALL, FollowLevel.CATCH_UP, FollowLevel.MUTED)

    /** The levels with one changed, as the server will have it. */
    fun withLevel(follow: FollowLevels?, id: String, level: FollowLevel): FollowLevels? =
        follow?.let { f -> f.copy(items = f.items.map { if (it.id == id) it.copy(level = level) else it }) }

    /** The group header's key in the list (Shared with me has no notebook). */
    fun groupKey(g: CatchUpGroup): String = g.notebookId ?: "shared:${g.title}"
}

/** The one return toast (ReturnRulesTest): mentions and Catch up merged; at most once per return. */
object ReturnRules {
    /** How long the app was away: from [leftAtMs] (when it went to the background, null: no return to count) to [nowMs]. */
    fun awaySecs(leftAtMs: Long?, nowMs: Long): ULong =
        if (leftAtMs == null || nowMs <= leftAtMs) 0uL else ((nowMs - leftAtMs) / 1000L).toULong()

    /** The notice for a summary; null when there is nothing to show or the panel is open (it shows the same thing). */
    fun notice(summary: ReturnSummary?, panelOpen: Boolean): MentionNotice? {
        if (summary == null || panelOpen || summary.text.isBlank()) return null
        val m = summary.mention
        return MentionNotice(
            text = summary.text,
            count = m?.count?.toInt() ?: 0,
            notificationId = m?.notificationId.orEmpty(),
            link = m?.let { MentionRules.link(it.link, it.pageId) },
            openCatchUp = summary.openTab == BellTab.CATCH_UP,
            hasCatchUp = summary.changes > 0u,
        )
    }

    /** What the toast's Open does. */
    sealed class Open {
        /** One mention with somewhere to go: mark it read and follow [link]. */
        data class Mention(val notificationId: String, val link: String) : Open()
        data class Panel(val tab: InboxTab) : Open()
    }

    fun open(n: MentionNotice): Open = when {
        n.openCatchUp -> Open.Panel(InboxTab.CatchUp)
        n.count == 1 && n.link != null && n.notificationId.isNotEmpty() -> Open.Mention(n.notificationId, n.link)
        else -> Open.Panel(InboxTab.ForYou)
    }
}
