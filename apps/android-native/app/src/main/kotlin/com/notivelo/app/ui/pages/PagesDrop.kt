package com.notivelo.app.ui.pages

import com.notivelo.app.data.TreeIndex

/**
 * A drag of several picked pages in the sections tree (the web's `pagesFor` and `movePages` in `treeDnd.ts`, Windows' `PageSelectRules`):
 * a drag that starts on one of several picked pages carries them all, and the drop puts them, kept together in the order the lists
 * show them, before or after a page that is not one of them, or at the end of a section. Pure, for the JVM tests (`PagesDropTest`).
 */
object PagesDrop {
    /** What the drop asks for: [ids] (in order) into [sectionId], at [index] among its pages that are not moving (null: last). */
    data class Move(val ids: List<String>, val sectionId: String, val index: Int?)

    /** The pages a drag of page [id] carries: every picked page when it is one of several (in list order), else just it. */
    fun carried(index: TreeIndex?, picked: List<String>, id: String): List<String> {
        if (index == null || picked.size < 2 || id !in picked) return listOf(id)
        val all = PageSelectRules.ordered(index, picked).map { it.id }
        return if (all.size > 1 && id in all) all else listOf(id)
    }

    /** The move a drop of [ids] makes; null where it is not allowed (onto one of them, onto a notebook) or would change nothing. */
    fun resolve(index: TreeIndex, ids: List<String>, targetKind: NodeKind, targetId: String, zone: DropZone): Move? {
        if (ids.isEmpty()) return null
        val section = when (targetKind) {
            NodeKind.Page -> if (targetId in ids) null else index.section(index.page(targetId)?.sectionId)
            NodeKind.Section -> index.section(targetId)
            NodeKind.Notebook -> null
        } ?: return null
        val before = index.pages(section).map { it.id }
        val stay = before.filter { it !in ids }
        var at: Int? = null
        if (targetKind == NodeKind.Page) {
            val i = stay.indexOf(targetId)
            if (i < 0) return null
            at = if (zone == DropZone.After) i + 1 else i
        }
        val to = at ?: stay.size
        val after = stay.subList(0, to) + ids + stay.subList(to, stay.size)
        return if (after == before) null else Move(ids, section.id, at)
    }

    /**
     * The single-page moves that put [moving] (in that order, kept together) into a section whose pages are [target], at [index] among
     * its pages that are not moving (null: at the end). The core moves one page at a time, and each move's index is among the section's
     * other pages at that moment, so pages that are in the section already and are still to move are counted where they sit.
     */
    fun steps(target: List<String>, moving: List<String>, index: Int?): List<Pair<String, Int>> {
        val stay = target.filter { it !in moving }
        val at = (index ?: stay.size).coerceIn(0, stay.size)
        val now = target.toMutableList()
        val out = mutableListOf<Pair<String, Int>>()
        for ((k, id) in moving.withIndex()) {
            now.remove(id)
            val to = if (k > 0) now.indexOf(moving[k - 1]) + 1 else if (at < stay.size) now.indexOf(stay[at]) else now.size
            now.add(to, id)
            out += id to to
        }
        return out
    }
}
