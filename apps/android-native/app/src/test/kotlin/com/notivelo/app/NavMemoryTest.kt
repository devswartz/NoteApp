package com.notivelo.app

import com.notivelo.app.data.AppState
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.NavMemory
import com.notivelo.app.data.NotebookOpen
import com.notivelo.app.data.Tab
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.data.TaskList
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.tasks.Json
import com.notivelo.app.ui.tasks.TaskGrouping
import com.notivelo.app.ui.tasks.TaskSort
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.app.ui.tasks.ViewQuery
import com.notivelo.core.Tree
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.LocalDate

/** Where you were, kept on the device (NavMemory), the notebook-open setting, the inline due menu's days. */
@OptIn(ExperimentalCoroutinesApi::class)
class NavMemoryTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FakeBackend
    private lateinit var store: MemoryStore

    private val tree1 = Tree(
        notebooks = listOf(notebook("nb1", "One", 1.0), notebook("nb0", "Zero", 0.0), notebook("nb3", "Three", 3.0)),
        sections = listOf(
            section("s1", "nb1", "Sec"), section("s0", "nb0", "Other"),
            section("s3", "nb3", "Empty", 0.0), section("s3b", "nb3", "Second", 1.0), section("s3sub", "nb3", "Sub", 0.0, parent = "s3"),
        ),
        pages = listOf(page("p1", "s1", "Page one"), page("p1b", "s1", "Page two", 1.0), page("p3", "s3b", "Later"), page("p3sub", "s3sub", "Nested")),
    )

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FakeBackend().apply { trees = mapOf("w1" to tree1) }
        store = MemoryStore()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun model() = AppViewModel(backend, store, dispatcher)

    @Test
    fun encodesAndDecodes() {
        val view = TaskView(q = "launch", priority = setOf(1, 2), sort = TaskSort.Priority, group = TaskGrouping.Assignee)
        val m = NavMemory(
            user = "u1", tab = Tab.Tasks, notebookId = "nb1", phoneNotebookId = "nb1", sectionId = "s1", pageId = "p1",
            taskList = TaskList.All, everyone = true, openViewId = "v1", view = ViewQuery.encode(view, TaskList.All),
            taskWorkspaces = listOf("w1"), lastPages = mapOf("nb1" to "p1", "nb2" to "p2"),
        )
        val back = NavMemory.decode(m.encode())
        assertEquals(m, back)
        assertEquals(view, ViewQuery.decode(back!!.view!!))
    }

    @Test
    fun junkReadsAsNothing() {
        assertNull(NavMemory.decode(null))
        assertNull(NavMemory.decode("not json"))
        assertNull(NavMemory.decode("[1,2]"))
        val odd = NavMemory.decode("""{"tab":"Nope","taskList":"Gone","myGroup":7}""")!!
        assertEquals(Tab.Notes, odd.tab)
        assertEquals(TaskList.Today, odd.taskList)
        assertEquals(TaskView.of(TaskList.Today), odd.applyTasks(AppState()).taskView)
    }

    /** What version 1 stored: every list shared one view, and only All tasks used its sort, group, search and Status. */
    private fun old(list: String, myGroup: String = "due", openViewId: String? = null): AppState {
        val view = """{"filters":{"q":"left over","priority":{"values":["1"],"not":false},"status":"done"},"sort":"title","group":"team"}"""
        val id = openViewId?.let { ""","openViewId":"$it"""" }.orEmpty()
        return NavMemory.decode("""{"v":1,"tab":"Tasks","taskList":"$list","myGroup":"$myGroup","view":${Json.str(view)}$id}""")!!.applyTasks(AppState())
    }

    @Test
    fun theTasksViewAnOlderVersionStoredStillOpens() {
        val today = old("Today")
        assertEquals(TaskView.of(TaskList.Today).copy(priority = setOf(1)), today.taskView)
        assertEquals(TaskGrouping.Place, old("My").taskView.group)
        assertEquals(TaskGrouping.Priority, old("My", myGroup = "priority").taskView.group)
        val all = old("All", openViewId = "v").also { assertEquals("v", it.openViewId) }.taskView
        assertEquals("left over", all.q)
        assertEquals(TaskGrouping.Team, all.group)
        assertEquals(TaskSort.Title, all.sort)
        // A saved view left behind for another list is not the open one.
        assertNull(old("Today", openViewId = "v").openViewId)
    }

    @Test
    fun lastPagesMoveToTheEndAndAreCapped() {
        var pages = mapOf("a" to "1", "b" to "2")
        pages = NavMemory.remember(pages, "a", "3")
        assertEquals(listOf("b", "a"), pages.keys.toList())
        assertEquals("3", pages["a"])
        repeat(NavMemory.MAX_NOTEBOOKS + 5) { pages = NavMemory.remember(pages, "n$it", "p") }
        assertEquals(NavMemory.MAX_NOTEBOOKS, pages.size)
        assertTrue("n${NavMemory.MAX_NOTEBOOKS + 4}" in pages)
    }

    @Test
    fun notebookTargets() {
        val index = TreeIndex(tree1)
        assertEquals("p1b", NotebookOpen.LastPage.target(index, "nb1", mapOf("nb1" to "p1b"))?.id)
        // A remembered page that is gone, or in another notebook, gives the overview.
        assertNull(NotebookOpen.LastPage.target(index, "nb1", mapOf("nb1" to "gone")))
        assertNull(NotebookOpen.LastPage.target(index, "nb0", mapOf("nb0" to "p1")))
        assertNull(NotebookOpen.Overview.target(index, "nb1", mapOf("nb1" to "p1")))
        assertEquals("p1", NotebookOpen.FirstPage.target(index, "nb1", emptyMap())?.id)
        // The first section has no pages of its own: its subsection's page comes before the next section's.
        assertEquals("p3sub", NotebookOpen.FirstPage.target(index, "nb3", emptyMap())?.id)
        assertNull(NotebookOpen.FirstPage.target(index, "nb0", emptyMap()))
        assertEquals(NotebookOpen.LastPage, NotebookOpen.of(null))
        assertEquals(NotebookOpen.FirstPage, NotebookOpen.of("first"))
    }

    @Test
    fun dueMenuDays() {
        // Wednesday 9 December 2026.
        val wed = LocalDate.of(2026, 12, 9)
        assertEquals(
            listOf("Today" to wed, "Tomorrow" to wed.plusDays(1), "This weekend" to LocalDate.of(2026, 12, 12), "Next week" to LocalDate.of(2026, 12, 14)),
            TaskEdit.dueMenu(wed),
        )
        // On a Saturday the weekend is today: left out.
        val sat = LocalDate.of(2026, 12, 12)
        assertEquals(listOf("Today", "Tomorrow", "Next week"), TaskEdit.dueMenu(sat).map { it.first })
    }

    @Test
    fun relaunchReopensTheTasksViewAndTheNotesPlace() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1b")
        vm.goTasks()
        vm.selectTaskList(TaskList.All)
        vm.setTaskView(vm.state.value.taskView.copy(q = "launch", priority = setOf(1), group = TaskGrouping.Priority))

        val again = model().state.value
        assertEquals(Tab.Tasks, again.tab)
        assertEquals(TaskList.All, again.taskList)
        assertEquals("launch", again.taskView.q)
        assertEquals(setOf(1), again.taskView.priority)
        assertEquals(TaskGrouping.Priority, again.taskView.group)
        assertEquals("p1b", again.pageId)
        assertEquals("s1", again.sectionId)
        assertEquals("nb1", again.notebookId)
    }

    private val tree2 = Tree(
        notebooks = listOf(notebook("nbX", "Other", 0.0)),
        sections = listOf(section("sX", "nbX", "Sec"), section("sY", "nbX", "More", 1.0)),
        pages = listOf(page("pX", "sX", "Elsewhere")),
    )

    @Test
    fun eachWorkspaceKeepsItsOwnPlace() {
        store.refreshToken = "t"
        backend.trees = mapOf("w1" to tree1, "w2" to tree2)
        val vm = model()
        vm.openPage("p1b")
        vm.openPage("pX")
        vm.openSection("sY")
        // Back in the first workspace: the page left there. In the second: the section, with no page.
        assertTrue(vm.openWorkspacePlace("w1"))
        assertEquals("p1b", vm.state.value.pageId)
        assertEquals("w1", vm.state.value.workspaceId)
        assertTrue(vm.openWorkspacePlace("w2"))
        assertEquals("sY", vm.state.value.sectionId)
        assertNull(vm.state.value.pageId)
        // It outlives a restart.
        val again = model()
        assertTrue(again.openWorkspacePlace("w1"))
        assertEquals("p1b", again.state.value.pageId)
    }

    @Test
    fun aKeptNotebookOpensItsSectionsAndNothingKeptOpensNothing() {
        store.refreshToken = "t"
        backend.trees = mapOf("w1" to tree1, "w2" to tree2)
        val vm = model()
        assertTrue(!vm.openWorkspacePlace("w2"))
        vm.openPhoneNotebook("nbX")
        vm.openPage("p1")
        assertTrue(vm.openWorkspacePlace("w2"))
        // As when the notebook is tapped on a phone: its sections, no page (#499).
        assertEquals("nbX", vm.state.value.phoneNotebookId)
        assertNull(vm.state.value.pageId)
        assertNull(vm.state.value.sectionId)
    }

    @Test
    fun relaunchOnNotesOpensThePage() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPhoneNotebook("nb3")
        vm.openPage("p3")
        val again = model().state.value
        assertEquals(Tab.Notes, again.tab)
        assertEquals("p3", again.pageId)
        assertEquals("nb3", again.phoneNotebookId)
    }

    @Test
    fun switchingBackToNotesKeepsThePlace() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1")
        vm.goTasks()
        vm.goNotes()
        assertEquals("p1", vm.state.value.pageId)
        // Notes again while on Notes: the overview.
        vm.goNotes()
        assertNull(vm.state.value.pageId)
    }

    @Test
    fun aNotebookOpensWhereTheSettingSays() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1b")
        vm.selectNotebook("nb0")
        assertNull(vm.state.value.pageId)
        vm.selectNotebook("nb1")
        assertEquals("p1b", vm.state.value.pageId)
        vm.setNotebookOpen(NotebookOpen.Overview)
        vm.selectNotebook("nb1")
        assertNull(vm.state.value.pageId)
        vm.setNotebookOpen(NotebookOpen.FirstPage)
        vm.selectNotebook("nb3")
        assertEquals("p3sub", vm.state.value.pageId)
        assertEquals("first", store.notebookOpen)
        // The setting is read at the next launch.
        assertEquals(NotebookOpen.FirstPage, model().state.value.notebookOpen)
    }

    @Test
    fun aPhoneNotebookShowsItsSectionsWhateverTheSettingSays() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1b")
        for (mode in NotebookOpen.entries) {
            vm.setNotebookOpen(mode)
            vm.openPhoneNotebook("nb1")
            assertEquals("nb1", vm.state.value.phoneNotebookId)
            assertNull(vm.state.value.sectionId)
            assertNull(vm.state.value.pageId)
        }
        // The last page is still remembered, for the "Continue" row.
        assertEquals("p1b", vm.state.value.lastPages["nb1"])
    }

    @Test
    fun signOutForgetsThePlace() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1")
        vm.signOut()
        assertNull(store.navMemory)
    }

    @Test
    fun selectModeStaysAfterAnActionUntilEnded() {
        store.refreshToken = "t"
        val vm = model()
        vm.startTaskSelect()
        assertTrue(vm.state.value.taskSelectMode)
        vm.toggleSelect("a")
        vm.clearSelection() // what the bar does after an action
        assertTrue(vm.state.value.taskSelectMode)
        vm.toggleSelect("a")
        vm.endTaskSelect()
        assertEquals(false, vm.state.value.taskSelectMode)
        assertTrue(vm.state.value.selection.isEmpty())
    }
}
