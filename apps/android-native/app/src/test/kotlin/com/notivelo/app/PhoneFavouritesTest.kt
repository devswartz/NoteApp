package com.notivelo.app

import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.phone.phoneFavourites
import com.notivelo.core.Tree
import org.junit.Assert.assertEquals
import org.junit.Test

/** The Favourites group on the phone's Notes screen (ui/phone/PhoneFavourites.kt; the web's NotesHome.tsx). */
class PhoneFavouritesTest {
    // Two workspaces' pages in one tree, as the Notes screen has them.
    private val index = TreeIndex(
        Tree(
            listOf(notebook("n1"), notebook("n2")),
            listOf(section("s1", "n1"), section("s2", "n2")),
            listOf(page("p1", "s1"), page("p2", "s1"), page("q1", "s2")),
        ),
    )

    @Test
    fun everyWorkspacesFavouritesAreListedInTheOrderAdded() {
        val favourites = mapOf("w1" to listOf("p2", "p1"), "w2" to listOf("q1"))
        assertEquals(listOf("p2", "p1", "q1"), phoneFavourites(index, favourites).map { it.id })
    }

    @Test
    fun aPageThatIsGoneIsLeftOutAndNoPageIsListedTwice() {
        val favourites = mapOf("w1" to listOf("gone", "p1"), "w2" to listOf("p1", "q1"))
        assertEquals(listOf("p1", "q1"), phoneFavourites(index, favourites).map { it.id })
    }

    @Test
    fun nothingWithoutFavouritesOrBeforeTheTreeIsRead() {
        assertEquals(emptyList<String>(), phoneFavourites(index, emptyMap()).map { it.id })
        assertEquals(emptyList<String>(), phoneFavourites(index, mapOf("w1" to listOf("gone"))).map { it.id })
        assertEquals(emptyList<String>(), phoneFavourites(null, mapOf("w1" to listOf("p1"))).map { it.id })
    }
}
