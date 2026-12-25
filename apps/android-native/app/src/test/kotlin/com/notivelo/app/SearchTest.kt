package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.SEARCH_DEBOUNCE_MS
import com.notivelo.app.data.SearchKind
import com.notivelo.app.data.SearchView
import com.notivelo.core.PageSearchHit
import com.notivelo.core.SearchResults
import com.notivelo.core.SnippetRun
import com.notivelo.core.Task
import com.notivelo.core.TaskSearchHit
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

/** The fake backend with a search that answers from a function and records what it was asked. */
private class SearchBackend(val base: FakeBackend) : Backend by base {
    val asked = mutableListOf<String>()
    var answer: (String) -> SearchResults = { SearchResults(emptyList(), emptyList()) }
    var fail: BackendError? = null

    override fun search(workspaceId: String, query: String, limit: Int): SearchResults {
        asked += query
        fail?.let { throw it }
        return answer(query)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class SearchTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var fake: FakeBackend
    private lateinit var backend: SearchBackend
    private val today = java.time.LocalDate.of(2026, 11, 21)

    private val tree = Tree(
        notebooks = listOf(notebook("nb", "Product")),
        sections = listOf(section("s1", "nb", "Roadmap"), section("s2", "nb", "Q4", parent = "s1")),
        pages = listOf(
            page("old", "s1", "Old", updatedAt = "2026-11-01T10:00:00Z"),
            page("new", "s2", "New", updatedAt = "2026-11-20T10:00:00Z"),
        ),
    )

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        // One workspace: search runs once per query (with several, the per-workspace fallback asks each).
        fake = FakeBackend().apply { trees = mapOf("w1" to tree); workspaces = listOf(workspace("w1", "First")) }
        backend = SearchBackend(fake)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun model(): AppViewModel {
        val store = MemoryStore(refreshToken = "t")
        return AppViewModel(backend, store, dispatcher) { today }
    }

    private fun hit(id: String, title: String) = PageSearchHit(id, title, null, emptyList(), "Product", "Roadmap", "Product › Roadmap")

    private fun task(id: String, title: String, done: Boolean) = TaskSearchHit(
        detailOf(
            Task(
                id = id, workspaceId = "w1", title = title, description = "", done = done, priority = 4.toUByte(), dueDate = "2026-11-30", dueTime = null,
                assigneeId = "u1", pageId = null, parentId = null, tagIds = emptyList(), checklistDone = null, checklistTotal = null,
                completedAt = null, createdAt = "", updatedAt = "", locked = false,
            ),
        ),
        null,
    )

    private fun elapse(ms: Long) {
        dispatcher.scheduler.advanceTimeBy(ms)
        dispatcher.scheduler.runCurrent()
    }

    @Test
    fun typingWaitsForAPauseAndAsksOnceForTheLastQuery() {
        backend.answer = { q -> SearchResults(listOf(hit("p", "Result for $q")), emptyList()) }
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("p")
        elapse(100)
        vm.setSearchQuery("pl")
        elapse(100)
        vm.setSearchQuery("pla")
        elapse(SEARCH_DEBOUNCE_MS - 1)
        assertTrue(backend.asked.isEmpty())
        assertTrue(vm.state.value.search!!.busy)
        elapse(1)
        assertEquals(listOf("pla"), backend.asked)
        val s = vm.state.value.search!!
        assertFalse(s.busy)
        assertEquals("pla", s.query)
        assertEquals(listOf("Result for pla"), s.results!!.pages.map { it.title })
    }

    @Test
    fun anAnswerForAnOlderQueryIsDropped() {
        // While the core works on "pl" the user types on: its answer must not replace the newer query's.
        lateinit var vm: AppViewModel
        backend.answer = { q ->
            if (q == "pl") vm.setSearchQuery("plan")
            SearchResults(listOf(hit("p-$q", "For $q")), emptyList())
        }
        vm = model()
        vm.openSearch()
        vm.setSearchQuery("pl")
        elapse(SEARCH_DEBOUNCE_MS)
        elapse(SEARCH_DEBOUNCE_MS)
        assertEquals(listOf("pl", "plan"), backend.asked)
        val s = vm.state.value.search!!
        assertEquals("plan", s.query)
        assertEquals(listOf("For plan"), s.results!!.pages.map { it.title })
    }

    @Test
    fun closingWhileWaitingAsksNothingAndClearingTheFieldClearsTheResults() {
        backend.answer = { SearchResults(listOf(hit("p", "Hit")), emptyList()) }
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("a")
        vm.closeSearch()
        elapse(SEARCH_DEBOUNCE_MS * 2)
        assertTrue(backend.asked.isEmpty())
        assertNull(vm.state.value.search)

        vm.openSearch()
        vm.setSearchQuery("a")
        elapse(SEARCH_DEBOUNCE_MS)
        assertEquals(1, vm.state.value.search!!.results!!.pages.size)
        vm.setSearchQuery("  ")
        elapse(SEARCH_DEBOUNCE_MS * 2)
        assertNull(vm.state.value.search!!.results)
        assertEquals(1, backend.asked.size)
    }

    private fun localTask(id: String, title: String, done: Boolean = false, locked: Boolean = false) = Task(
        id = id, workspaceId = "w1", title = title, description = "", done = done, priority = 4.toUByte(), dueDate = null, dueTime = null,
        assigneeId = "u1", pageId = null, parentId = null, tagIds = emptyList(), checklistDone = null, checklistTotal = null,
        completedAt = null, createdAt = "", updatedAt = "", locked = locked,
    )

    @Test
    fun titleMatchesShowAtOnceBeforeTheCoreIsAsked() {
        fake.tasks = listOf(localTask("t1", "Renew passport"), localTask("t2", "New shoes", done = true), localTask("t3", "New secret", locked = true))
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("NEW")
        assertTrue(backend.asked.isEmpty())
        val groups = SearchView.groups(vm.state.value)
        assertEquals(listOf("Pages", "Tasks", ""), groups.map { it.title })
        assertEquals(listOf("new"), groups[0].rows.map { it.id })
        assertEquals("Product › Roadmap › Q4", groups[0].rows[0].path)
        // Open before done; a locked task's title is not searched.
        assertEquals(listOf("t1", "t2"), groups[1].rows.map { it.id })
        assertFalse(SearchView.empty(vm.state.value))
    }

    @Test
    fun titleMatchesStayWhenTheCoreAnswersAndItsOtherHitsFollow() {
        fake.tasks = listOf(localTask("t1", "New shoes", done = true))
        backend.answer = {
            SearchResults(
                pages = listOf(hit("new", "New"), hit("body", "Budget")),
                tasks = listOf(task("t1", "New shoes", false), task("t9", "Call about the new car", false)),
            )
        }
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("new")
        elapse(SEARCH_DEBOUNCE_MS)
        val groups = SearchView.groups(vm.state.value)
        // The title match once, first, with the tree's path; then the page whose text matched.
        assertEquals(listOf("new", "body"), groups[0].rows.map { it.id })
        assertEquals("Product › Roadmap › Q4", groups[0].rows[0].path)
        // Each task once; the device's copy (ticked) wins over the server's.
        assertEquals(listOf("t9", "t1"), groups[1].rows.map { it.id })
        assertTrue(groups[1].rows[1].done)
    }

    @Test
    fun withoutAConnectionTheTitleMatchesStayAndNothingIsSaid() {
        backend.fail = BackendError.Offline("no network")
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("old")
        elapse(SEARCH_DEBOUNCE_MS)
        assertNull(vm.state.value.notice)
        assertFalse(vm.state.value.search!!.busy)
        assertEquals(listOf("old"), SearchView.groups(vm.state.value)[0].rows.map { it.id })
        assertFalse(SearchView.empty(vm.state.value))
    }

    @Test
    fun atMostEightTitleMatchesAreListed() {
        val many = Tree(tree.notebooks, tree.sections, (1..12).map { page("p$it", "s1", "Plan $it") })
        fake.trees = mapOf("w1" to many)
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("plan")
        assertEquals(SearchView.MAX_TITLES, SearchView.groups(vm.state.value)[0].rows.size)
    }

    @Test
    fun aFailedSearchSaysSoAndStopsLoading() {
        backend.fail = BackendError.Other("broken")
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("x")
        elapse(SEARCH_DEBOUNCE_MS)
        assertEquals("Could not search.", vm.state.value.notice)
        assertFalse(vm.state.value.search!!.busy)
    }

    @Test
    fun createTaskOpensTheQuickAddWithTheTypedText() {
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("Call Sam")
        vm.newTaskFrom("Call Sam")
        assertNull(vm.state.value.search)
        assertEquals("Call Sam", vm.state.value.quickAdd?.text)
    }

    @Test
    fun anEmptyPaletteListsTheRecentPagesWithTheirPath() {
        val vm = model()
        vm.openSearch()
        val groups = SearchView.groups(vm.state.value)
        assertEquals(listOf("Recent pages"), groups.map { it.title })
        assertEquals(listOf("new", "old"), groups[0].rows.map { it.id })
        assertEquals("Product › Roadmap › Q4", groups[0].rows[0].path)
        assertEquals("Product › Roadmap", groups[0].rows[1].path)
    }

    @Test
    fun typedResultsGroupPagesThenOpenTasksFirstThenCreate() {
        backend.answer = {
            SearchResults(
                pages = listOf(hit("a", "A"), hit("b", "B")),
                tasks = listOf(task("t-done", "Done one", true), task("t-open", "Open one", false)),
            )
        }
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("one")
        elapse(SEARCH_DEBOUNCE_MS)
        val groups = SearchView.groups(vm.state.value)
        assertEquals(listOf("Pages", "Tasks", ""), groups.map { it.title })
        assertEquals(listOf("A", "B"), groups[0].rows.map { it.label })
        assertEquals(listOf("t-open", "t-done"), groups[1].rows.map { it.id })
        assertEquals(SearchKind.Create, groups[2].rows[0].kind)
        assertEquals("one", groups[2].rows[0].label)
        assertFalse(SearchView.empty(vm.state.value))
    }

    @Test
    fun noHitsShowsNoResultsButStillOffersToCreate() {
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("zzz")
        elapse(SEARCH_DEBOUNCE_MS)
        assertTrue(SearchView.empty(vm.state.value))
        assertEquals(listOf(SearchKind.Create), SearchView.groups(vm.state.value).flatMap { g -> g.rows.map { it.kind } })
    }

    @Test
    fun aSnippetKeepsItsMatchedRuns() {
        backend.answer = {
            SearchResults(listOf(PageSearchHit("p", "T", null, listOf(SnippetRun("see ", false), SnippetRun("plan", true)), "N", "S", "N › S")), emptyList())
        }
        val vm = model()
        vm.openSearch()
        vm.setSearchQuery("plan")
        elapse(SEARCH_DEBOUNCE_MS)
        val row = SearchView.groups(vm.state.value)[0].rows[0]
        assertEquals(listOf(false, true), row.snippet.map { it.matched })
    }
}
