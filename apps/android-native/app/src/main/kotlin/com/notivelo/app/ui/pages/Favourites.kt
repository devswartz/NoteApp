package com.notivelo.app.ui.pages

import com.notivelo.app.data.TreeIndex
import com.notivelo.core.PageMeta

/**
 * The favourite pages kept on this device: one list across every workspace (the web's `favs`), stored as `pageId,pageId`.
 * Older versions kept one line per workspace, `workspaceId=pageId,pageId`; those lines are read into the one list, in order.
 */
object Favourites {
    fun parse(text: String?): List<String> {
        if (text.isNullOrBlank()) return emptyList()
        return text.lines().flatMap { line -> line.substringAfter('=').split(',') }.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    }

    fun write(ids: List<String>): String? = ids.joinToString(",").ifEmpty { null }

    /** Adds [id] at the end, or removes it when it is there. */
    fun toggle(ids: List<String>, id: String): List<String> = if (id in ids) ids - id else ids + id

    /** [id] put just before or after [target] (a drag in the Favourites group; the web's `moveFavorite`). An id that is not a favourite changes nothing. */
    fun move(ids: List<String>, id: String, target: String, after: Boolean): List<String> {
        if (id == target || id !in ids) return ids
        val rest = ids - id
        val at = rest.indexOf(target)
        if (at < 0) return ids
        return rest.toMutableList().apply { add(if (after) at + 1 else at, id) }
    }

    /** The favourites that still exist (in any workspace), in the order they were added. */
    fun pages(index: TreeIndex, ids: List<String>): List<PageMeta> = ids.mapNotNull { index.page(it) }

    /** The Recent group: the most recently edited pages. */
    const val RECENT_LIMIT = 5

    /** The Recent group's pages (the web's NotesPanel): the most recent, leaving out the favourites and the page that is open. */
    fun recent(index: TreeIndex, favourites: List<String>, openPageId: String?, limit: Int = RECENT_LIMIT): List<PageMeta> =
        index.recent(Int.MAX_VALUE).filter { it.id !in favourites && it.id != openPageId }.take(limit)
}
