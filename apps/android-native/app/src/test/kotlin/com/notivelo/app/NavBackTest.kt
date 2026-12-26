package com.notivelo.app

import com.notivelo.app.data.AppState
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.NavPlaces
import com.notivelo.app.data.Phase
import com.notivelo.app.data.SettingsState
import com.notivelo.app.data.Tab
import com.notivelo.app.data.TaskList
import com.notivelo.core.NavKind
import com.notivelo.core.NavPlace
import com.notivelo.core.Tree
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Back and Forward (data/NavBack.kt): which place a state shows, which places are gone, and the two buttons on the view model. */
@OptIn(ExperimentalCoroutinesApi::class)
class NavBackTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FakeBackend
    private lateinit var store: MemoryStore

    private val tree1 = Tree(
        notebooks = listOf(notebook("nb1", "One", 1.0), notebook("nb0", "Zero", 0.0)),
        sections = listOf(section("s1", "nb1", "Sec"), section("s0", "nb0", "Other")),
        pages = listOf(page("p1", "s1", "Page one"), page("p1b", "s1", "Page two")),
    )
    private val tree2 = Tree(listOf(notebook("nb2", "Two")), listOf(section("s2", "nb2")), listOf(page("p2", "s2")))

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FakeBackend().apply { trees = mapOf("w1" to tree1, "w2" to tree2) }
        store = MemoryStore(refreshToken = "t")
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    /** Root says which shell is on screen once it is composed; nothing is recorded before. */
    private fun model(phone: Boolean = false) = AppViewModel(backend, store, dispatcher).also { it.setPhoneLayout(phone) }

    // The place a state shows

    @Test
    fun aPageASectionAndANotebookAreThePlacesOfNotes() {
        val s = AppState(tree = tree1, notebookId = "nb0")
        assertEquals(NavPlace(NavKind.PAGE, "p1", "nb1"), NavPlaces.shown(s.copy(sectionId = "s1", pageId = "p1")))
        assertEquals(NavPlace(NavKind.SECTION, "s1", "nb1"), NavPlaces.shown(s.copy(sectionId = "s1")))
        assertEquals(NavPlace(NavKind.NOTEBOOK, "nb0", "nb0"), NavPlaces.shown(s))
        // A tablet with no notebook yet shows nothing to come back to.
        assertNull(NavPlaces.shown(AppState()))
    }

    @Test
    fun thePhoneRecordsTheNotebookItDrilledIntoAndTheListOfNotebooks() {
        val s = AppState(tree = tree1, notebookId = "nb0", phoneLayout = true)
        assertEquals(NavPlace(NavKind.NOTEBOOK, "", null), NavPlaces.shown(s))
        assertEquals(NavPlace(NavKind.NOTEBOOK, "nb1", "nb1"), NavPlaces.shown(s.copy(phoneNotebookId = "nb1")))
    }

    @Test
    fun tasksAndSettingsArePlacesAndTheSearchTabIsNot() {
        assertEquals(NavPlace(NavKind.TASKS, "Upcoming", null), NavPlaces.shown(AppState(tab = Tab.Tasks, taskList = TaskList.Upcoming)))
        assertEquals(NavPlace(NavKind.SETTINGS, "", null), NavPlaces.shown(AppState(tab = Tab.Tasks, settings = SettingsState())))
        assertNull(NavPlaces.shown(AppState(tab = Tab.Search)))
    }

    @Test
    fun deletedPlacesAreGoneAndNothingIsWhileTheTreeLoads() {
        val places = listOf(
            NavPlace(NavKind.PAGE, "p1", "nb1"), NavPlace(NavKind.PAGE, "deleted", "nb1"), NavPlace(NavKind.SECTION, "s1", "nb1"),
            NavPlace(NavKind.SECTION, "deleted", "nb1"), NavPlace(NavKind.NOTEBOOK, "nb1", "nb1"), NavPlace(NavKind.NOTEBOOK, "deleted", null),
            NavPlace(NavKind.NOTEBOOK, "", null), NavPlace(NavKind.TASKS, "Today", null), NavPlace(NavKind.SETTINGS, "", null),
        )
        val tablet = AppState(tree = tree1)
        assertEquals(listOf("deleted", "deleted", "deleted", ""), NavPlaces.gone(tablet, places).map { it.id })
        // The list of notebooks is a screen of the phone.
        assertEquals(listOf("deleted", "deleted", "deleted"), NavPlaces.gone(tablet.copy(phoneLayout = true), places).map { it.id })
        assertTrue(NavPlaces.gone(AppState(), places).isEmpty())
    }

    // The buttons

    @Test
    fun backReturnsToThePlaceBeforeAndForwardRedoesIt() {
        val vm = model()
        vm.openPage("p1")
        vm.openSection("s0")
        vm.openPage("p2")
        assertTrue(vm.state.value.canGoBack)
        assertFalse(vm.state.value.canGoForward)

        vm.goHistory(true)
        assertEquals("s0", vm.state.value.sectionId)
        assertNull(vm.state.value.pageId)
        assertTrue(vm.state.value.canGoForward)
        vm.goHistory(true)
        assertEquals("p1", vm.state.value.pageId)
        assertEquals("nb1", vm.state.value.notebookId)

        vm.goHistory(false)
        assertEquals("s0", vm.state.value.sectionId)
        assertNull(vm.state.value.pageId)
        vm.goHistory(false)
        assertEquals("p2", vm.state.value.pageId)
        // The other workspace's page: the workspace in focus follows.
        assertEquals("w2", vm.state.value.workspaceId)
        assertFalse(vm.state.value.canGoForward)
        // Nothing ahead: Forward does nothing.
        vm.goHistory(false)
        assertEquals("p2", vm.state.value.pageId)
    }

    @Test
    fun somewhereNewAfterGoingBackDropsWhatWasAhead() {
        val vm = model()
        vm.openPage("p1")
        vm.openPage("p2")
        vm.goHistory(true)
        assertTrue(vm.state.value.canGoForward)
        vm.openPage("p1b")
        assertFalse(vm.state.value.canGoForward)
        vm.goHistory(true)
        assertEquals("p1", vm.state.value.pageId)
    }

    @Test
    fun theSamePlaceAgainAddsNothing() {
        val vm = model()
        vm.openPage("p1")
        vm.openPage("p2")
        vm.openPage("p2")
        vm.goHistory(true)
        assertEquals("p1", vm.state.value.pageId)
    }

    @Test
    fun aPageDeletedSinceIsSkipped() {
        val vm = model()
        vm.openPage("p1")
        vm.openPage("p1b")
        vm.openPage("p2")
        backend.trees = mapOf("w1" to tree1.copy(pages = tree1.pages.filter { it.id != "p1b" }), "w2" to tree2)
        vm.reloadTree()
        vm.goHistory(true)
        assertEquals("p1", vm.state.value.pageId)
        vm.goHistory(false)
        assertEquals("p2", vm.state.value.pageId)
    }

    @Test
    fun backIsOffWhenOnlyDeletedPlacesAreBehind() {
        val vm = model(phone = true)
        vm.openPhoneNotebook("nb1")
        vm.openPage("p1")
        vm.goTasks()
        assertTrue(vm.state.value.canGoBack)
        // The notebook and its page go: only the list of notebooks is left behind Tasks.
        backend.trees = mapOf("w1" to tree1.copy(notebooks = tree1.notebooks.filter { it.id != "nb1" }, sections = tree1.sections.filter { it.id != "s1" }, pages = emptyList()), "w2" to tree2)
        vm.reloadTree()
        vm.goHistory(true)
        assertEquals(Tab.Notes, vm.state.value.tab)
        assertNull(vm.state.value.phoneNotebookId)
        assertNull(vm.state.value.pageId)
        assertFalse(vm.state.value.canGoBack)
    }

    @Test
    fun tasksAndSettingsAreComeBackTo() {
        val vm = model()
        vm.openPage("p1")
        vm.goTasks()
        vm.selectTaskList(TaskList.Upcoming)
        vm.openSettings()
        vm.openPage("p2")

        vm.goHistory(true)
        assertTrue(vm.state.value.settings != null)
        vm.goHistory(true)
        assertNull(vm.state.value.settings)
        assertEquals(Tab.Tasks, vm.state.value.tab)
        assertEquals(TaskList.Upcoming, vm.state.value.taskList)
        vm.goHistory(true)
        assertEquals(Tab.Tasks, vm.state.value.tab)
        assertFalse(vm.state.value.taskList == TaskList.Upcoming)
        vm.goHistory(true)
        assertEquals(Tab.Notes, vm.state.value.tab)
        assertEquals("p1", vm.state.value.pageId)
    }

    @Test
    fun thePhoneGoesBackThroughItsDrillDown() {
        val vm = model(phone = true)
        vm.openPhoneNotebook("nb1")
        vm.openSection("s1")
        vm.openPage("p1")
        vm.goHistory(true)
        assertEquals("s1", vm.state.value.sectionId)
        assertNull(vm.state.value.pageId)
        vm.goHistory(true)
        assertEquals("nb1", vm.state.value.phoneNotebookId)
        assertNull(vm.state.value.sectionId)
        vm.goHistory(true)
        assertNull(vm.state.value.phoneNotebookId)
        vm.goHistory(false)
        assertEquals("nb1", vm.state.value.phoneNotebookId)
    }

    @Test
    fun aPageOpenedFromSearchIsNavigationAndClosesTheSearch() {
        val vm = model()
        vm.openPage("p1")
        vm.openSearch()
        // Searching itself is not a place.
        vm.openPage("p2")
        vm.openSearch()
        vm.goHistory(true)
        assertNull(vm.state.value.search)
        assertEquals("p1", vm.state.value.pageId)
    }

    @Test
    fun signingOutForgetsThePlaces() {
        val vm = model()
        vm.openPage("p1")
        vm.openPage("p2")
        assertTrue(vm.state.value.canGoBack)
        vm.signOut()
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertFalse(vm.state.value.canGoBack)
        assertFalse(vm.state.value.canGoForward)
        vm.goHistory(true)
        assertEquals(Phase.SignedOut, vm.state.value.phase)
    }
}
