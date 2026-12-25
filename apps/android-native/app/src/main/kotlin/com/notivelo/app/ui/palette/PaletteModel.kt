package com.notivelo.app.ui.palette

import com.notivelo.app.data.SearchGroup
import com.notivelo.app.data.SearchKind
import com.notivelo.app.data.SearchRow

/** One line of the palette: a search result or a command. */
class PaletteItem(val row: SearchRow?, val command: PaletteCommand?)

class PaletteSection(val title: String, val items: List<PaletteItem>)

/** The palette's lines in the web's order: recent pages (or Pages, Tasks), then Actions, then "Create task". */
object PaletteModel {
    const val ACTIONS = "Actions"

    fun sections(found: List<SearchGroup>, query: String, commands: List<PaletteCommand> = PaletteCommands.all): List<PaletteSection> {
        val groups = found.map { g -> PaletteSection(g.title, g.rows.map { PaletteItem(it, null) }) }
        val actions = PaletteCommands.filter(query, commands)
        if (actions.isEmpty()) return groups
        val section = PaletteSection(ACTIONS, actions.map { PaletteItem(null, it) })
        // "Create task" (the group with no title) stays last, below the actions.
        val create = groups.indexOfFirst { g -> g.items.any { it.row?.kind == SearchKind.Create } }
        return if (create < 0) groups + section else groups.take(create) + section + groups.drop(create)
    }

    fun flat(sections: List<PaletteSection>): List<PaletteItem> = sections.flatMap { it.items }

    /**
     * Ctrl/Cmd+Enter (the web's CommandPalette `alt`): the task the highlighted line completes or reopens, the palette staying open;
     * null on a page, a command or "Create task", where it runs the line as Enter does.
     */
    fun altTask(item: PaletteItem?): String? = item?.row?.takeIf { it.kind == SearchKind.Task }?.id

    /** Up and Down move the highlight, wrapping at both ends; with no lines it stays 0. */
    fun move(active: Int, delta: Int, count: Int): Int = if (count == 0) 0 else ((active + delta) % count + count) % count
}
