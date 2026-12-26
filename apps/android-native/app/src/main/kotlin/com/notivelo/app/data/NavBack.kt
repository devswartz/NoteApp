package com.notivelo.app.data

import com.notivelo.core.NavHistory
import com.notivelo.core.NavKind
import com.notivelo.core.NavPlace

/**
 * Back and Forward through what the app has shown, as in a browser (the Mac's NavBack.swift, Windows' ShellView.History.cs).
 * The history itself (what is pushed, what is skipped) is the core's `NavHistory`, shared with those; this file says which
 * place the app is showing, which places are gone, and [AppViewModel.goHistory] shows one again. One per window, in memory
 * only. The system Back keeps its own meaning (Root.kt): these are the two toolbar buttons.
 */
interface PlaceHistory {
    /** The app now shows [place] (the same place again adds nothing). */
    fun visit(place: NavPlace)

    /** Every place held, oldest first. */
    fun places(): List<NavPlace>

    fun canGo(back: Boolean, current: NavPlace?, gone: List<NavPlace>): Boolean

    /** Goes back or forward and returns the place to show, or null (nothing moves). */
    fun go(back: Boolean, current: NavPlace?, gone: List<NavPlace>): NavPlace?

    fun clear()
}

/** No history: both buttons stay off (a [Backend] without the core, as in the previews). */
object NoPlaceHistory : PlaceHistory {
    override fun visit(place: NavPlace) {}
    override fun places(): List<NavPlace> = emptyList()
    override fun canGo(back: Boolean, current: NavPlace?, gone: List<NavPlace>) = false
    override fun go(back: Boolean, current: NavPlace?, gone: List<NavPlace>): NavPlace? = null
    override fun clear() {}
}

/** The core's history (crates/nv-core/src/nav_history.rs). */
class CorePlaceHistory : PlaceHistory {
    private val core = NavHistory()

    override fun visit(place: NavPlace) = core.visit(place)
    override fun places(): List<NavPlace> = core.places()
    override fun canGo(back: Boolean, current: NavPlace?, gone: List<NavPlace>) = core.canGo(back, current, gone)
    override fun go(back: Boolean, current: NavPlace?, gone: List<NavPlace>): NavPlace? = core.go(back, current, gone)
    override fun clear() = core.clear()
}

object NavPlaces {
    /**
     * The place [s] shows; null for what is not returned to (the phone's Search tab, a tablet with no notebook yet).
     * Moving inside a page, the search palette, a task's detail and the member screens are not places.
     */
    fun shown(s: AppState): NavPlace? {
        if (s.settings != null) return NavPlace(NavKind.SETTINGS, "", null)
        return when (s.tab) {
            Tab.Search -> null
            Tab.Tasks -> NavPlace(NavKind.TASKS, s.taskList.name, null)
            Tab.Notes -> {
                val tree = s.tree
                val pageId = s.pageId
                val sectionId = s.sectionId
                when {
                    pageId != null -> {
                        // A page names its own notebook, which can be another than the one the sidebar showed a moment ago.
                        val section = tree?.pages?.firstOrNull { it.id == pageId }?.sectionId
                        val notebook = tree?.sections?.firstOrNull { it.id == section }?.notebookId
                        NavPlace(NavKind.PAGE, pageId, notebook ?: s.notebookId)
                    }
                    sectionId != null -> NavPlace(NavKind.SECTION, sectionId, tree?.sections?.firstOrNull { it.id == sectionId }?.notebookId ?: s.notebookId)
                    // The phone's Notes drills into `phoneNotebookId` (none: the list of notebooks); the tablet shows `notebookId`'s overview.
                    s.phoneLayout -> NavPlace(NavKind.NOTEBOOK, s.phoneNotebookId.orEmpty(), s.phoneNotebookId)
                    else -> s.notebookId?.let { NavPlace(NavKind.NOTEBOOK, it, it) }
                }
            }
        }
    }

    /** The [places] that were deleted or are no longer shared with this person (none while the tree is loading). */
    fun gone(s: AppState, places: List<NavPlace>): List<NavPlace> {
        val tree = s.tree ?: return emptyList()
        val pages = tree.pages.mapTo(HashSet()) { it.id }
        val sections = tree.sections.mapTo(HashSet()) { it.id }
        val notebooks = tree.notebooks.mapTo(HashSet()) { it.id }
        return places.filter { place ->
            when (place.kind) {
                NavKind.PAGE -> place.id !in pages
                NavKind.SECTION -> place.id !in sections
                // The list of notebooks (no id) is a phone's place: a tablet has no such screen.
                NavKind.NOTEBOOK -> if (place.id.isEmpty()) !s.phoneLayout else place.id !in notebooks
                NavKind.TASKS, NavKind.CALENDAR, NavKind.SETTINGS -> false
            }
        }
    }
}
