package com.notivelo.app.ui.pages

import com.notivelo.app.data.TreeIndex
import com.notivelo.core.PageMeta

/** The favourite pages kept per device: one line per workspace, `workspaceId=pageId,pageId`. */
object Favourites {
    fun parse(text: String?): Map<String, List<String>> {
        if (text.isNullOrBlank()) return emptyMap()
        val out = linkedMapOf<String, List<String>>()
        for (line in text.lines()) {
            val eq = line.indexOf('=')
            if (eq <= 0) continue
            val ids = line.substring(eq + 1).split(',').filter { it.isNotBlank() }.distinct()
            if (ids.isNotEmpty()) out[line.substring(0, eq)] = ids
        }
        return out
    }

    fun write(all: Map<String, List<String>>): String? =
        all.filterValues { it.isNotEmpty() }.entries.joinToString("\n") { (ws, ids) -> "$ws=${ids.joinToString(",")}" }.ifEmpty { null }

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

    /** The favourites of the workspace that still exist, in the order they were added. */
    fun pages(index: TreeIndex, ids: List<String>): List<PageMeta> = ids.mapNotNull { index.page(it) }

    /** The Recent group: the most recently edited pages. */
    const val RECENT_LIMIT = 5

    /** The Recent group's pages (the web's NotesPanel): the most recent, leaving out the favourites and the page that is open. */
    fun recent(index: TreeIndex, favourites: List<String>, openPageId: String?, limit: Int = RECENT_LIMIT): List<PageMeta> =
        index.recent(Int.MAX_VALUE).filter { it.id !in favourites && it.id != openPageId }.take(limit)
}
