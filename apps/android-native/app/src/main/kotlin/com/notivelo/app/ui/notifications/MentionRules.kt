package com.notivelo.app.ui.notifications

import androidx.compose.runtime.Immutable
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * The notice for @mentions missed while the app was away (crates/nv-core/src/catch_up.rs). Android has no push (no FCM in this
 * app), so this catch-up is how a mention reaches the user outside the bell.
 */
@Immutable
data class MentionNotice(
    val text: String,
    val count: Int,
    /** The newest mention: marked read when the notice is opened (count 1 only). */
    val notificationId: String,
    /** What Open follows (an in-app path, maybe with `?thread=`), or null when there is nowhere to go. */
    val link: String?,
    /** Open goes to the bell's Catch up tab (a summary with no mentions). */
    val openCatchUp: Boolean = false,
    /** The summary counts Catch up changes: "Don't show again" turns the summary setting off. */
    val hasCatchUp: Boolean = false,
)

object MentionRules {
    /** At most one catch-up call per this long (sign-in and every return to the front). */
    const val THROTTLE_MS = 30_000L

    /** How far back the first catch-up on a device looks. */
    const val FIRST_LOOK_BACK_HOURS = 24L

    /** How long the notice stays when left alone. */
    const val SHOW_MS = 10_000L

    private val iso = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

    /** An instant as the server writes `createdAt` (UTC, milliseconds), so markers compare as text. */
    fun iso(at: Instant): String = iso.format(at)

    /** The marker to send: the stored one, else a day before [now]. */
    fun seenAfter(stored: String?, now: Instant): String =
        stored?.takeIf { it.isNotBlank() } ?: iso(now.minusSeconds(FIRST_LOOK_BACK_HOURS * 3600))

    /** True when a catch-up may run at [nowMs] after the last one at [lastMs] (null: none yet). A clock that went back allows one. */
    fun shouldCheck(lastMs: Long?, nowMs: Long): Boolean =
        lastMs == null || nowMs < lastMs || nowMs - lastMs >= THROTTLE_MS

    /** "You were mentioned in “Roadmap”", or "3 new mentions · newest in “Roadmap”". */
    fun text(count: Int, pageTitle: String?, title: String): String {
        val page = pageTitle?.takeIf { it.isNotBlank() }
        return if (count <= 1) {
            if (page != null) "You were mentioned in “$page”" else title
        } else {
            if (page != null) "$count new mentions · newest in “$page”" else "$count new mentions"
        }
    }

    /** Where Open goes: the link, else the page. */
    fun link(link: String?, pageId: String?): String? =
        link?.takeIf { it.isNotBlank() } ?: pageId?.takeIf { it.isNotBlank() }?.let { "/page/$it" }

    fun notice(count: Int, notificationId: String, title: String, pageTitle: String?, link: String?, pageId: String?): MentionNotice =
        MentionNotice(text(count, pageTitle, title), count, notificationId, link(link, pageId))
}
