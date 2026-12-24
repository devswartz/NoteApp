package com.notivelo.app.data

/**
 * A place in Notes kept for a workspace (SessionStore.wsMemory): the place last visited in each workspace, per person, on this device
 * (docs/design/remember-page-per-workspace.md; the web's wsMemory.ts). The rules and the stored JSON are the core's (ws_memory.rs), the
 * same on every platform, reached through [Backend.rememberPlace] and [Backend.keptPlace]. A link to a workspace alone opens the place
 * kept for it. Picking a notebook (a phone shows its sections) and links to a page are not changed by this.
 */
sealed interface WsPlace {
    val id: String

    data class Page(override val id: String) : WsPlace
    /** A section with no page open. */
    data class Section(override val id: String) : WsPlace
    /** A notebook's own screen. */
    data class Notebook(override val id: String) : WsPlace

    companion object {
        /** The Notes place [s] shows with its workspace, notebook and section; null outside Notes or before the tree is there. */
        fun of(s: AppState): Shown? {
            if (s.tab != Tab.Notes) return null
            val index = s.tree?.let(::TreeIndex) ?: return null
            val page = index.page(s.pageId)
            val section = index.section(page?.sectionId ?: s.sectionId)
            val notebook = section?.notebookId ?: index.notebook(s.phoneNotebookId ?: s.notebookId)?.id ?: return null
            val ws = s.notebookWs[notebook] ?: return null
            val place = when {
                page != null -> Page(page.id)
                section != null -> Section(section.id)
                else -> Notebook(notebook)
            }
            return Shown(ws, place, notebook, section?.id)
        }
    }

    data class Shown(val workspaceId: String, val place: WsPlace, val notebookId: String, val sectionId: String?)
}
