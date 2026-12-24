package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.pages.NotebookMoveRules
import com.notivelo.app.ui.pages.NotebookMoveText
import com.notivelo.app.ui.pages.TreeDialog
import com.notivelo.core.NotebookWorkspaceMove
import com.notivelo.core.Tree
import com.notivelo.core.UnassignedTask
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

private fun plan(
    dryRun: Boolean = true,
    to: String = "w2",
    removedAccess: List<String> = emptyList(),
    teams: List<String> = emptyList(),
    unassigned: List<UnassignedTask> = emptyList(),
    droppedTags: List<String> = emptyList(),
    taskTeams: Int = 0,
    shared: Boolean = false,
    movedTasks: Int = 0,
) = NotebookWorkspaceMove(
    dryRun = dryRun, workspaceId = to, removedAccess = removedAccess, teamsRemovedFromSharing = teams, unassigned = unassigned,
    droppedTags = droppedTags, taskTeamsRemoved = taskTeams.toUInt(), sharedWithWorkspace = shared, movedTasks = movedTasks.toUInt(),
)

/** Moves a notebook between the fake's workspace trees as the server would; a dry run changes nothing. */
class MoveBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val moves = mutableListOf<String>()
    var fail: BackendError? = null
    var answer = plan(removedAccess = listOf("Ana"), movedTasks = 3)

    override fun moveNotebookToWorkspace(notebookId: String, workspaceId: String, dryRun: Boolean): NotebookWorkspaceMove {
        moves += "$notebookId>$workspaceId:${if (dryRun) "dry" else "real"}"
        fail?.let { throw it }
        if (!dryRun) {
            val from = base.trees.entries.first { e -> e.value.notebooks.any { it.id == notebookId } }
            val nb = from.value.notebooks.first { it.id == notebookId }
            val sections = from.value.sections.filter { it.notebookId == notebookId }
            val ids = sections.map { it.id }.toSet()
            val pages = from.value.pages.filter { it.sectionId in ids }
            val target = base.trees[workspaceId] ?: Tree(emptyList(), emptyList(), emptyList())
            base.trees = base.trees +
                (from.key to from.value.copy(notebooks = from.value.notebooks - nb, sections = from.value.sections - sections.toSet(), pages = from.value.pages - pages.toSet())) +
                (workspaceId to target.copy(notebooks = target.notebooks + nb, sections = target.sections + sections, pages = target.pages + pages))
        }
        return answer.copy(dryRun = dryRun, workspaceId = workspaceId)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class NotebookMoveTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: MoveBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = MoveBackend()
        backend.base.trees = mapOf(
            "w1" to Tree(
                notebooks = listOf(notebook("n1", "Work", 0.0), notebook("n2", "Home", 1.0)),
                sections = listOf(section("s1", "n1", "Inbox"), section("s2", "n2", "Chores")),
                pages = listOf(page("p1", "s1", "Hello"), page("p2", "s2", "Bins")),
            ),
            "w2" to Tree(notebooks = listOf(notebook("n3", "Club")), sections = listOf(section("s3", "n3", "General")), pages = emptyList()),
        )
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun aNotebookGoesToYourOtherWorkspacesWhereYouCanAdd() {
        val all = listOf(workspace("w1", "First"), workspace("w2", "Second"), workspace("w3", "Read only").copy(role = "viewer"), workspace("w4", "Team").copy(role = "member"))
        assertEquals(listOf("w2", "w4"), NotebookMoveRules.targets(all, "w1").map { it.id })
        assertTrue(NotebookMoveRules.canMove(true, "w1", all))
        // Not without Manage on the notebook, and not with nowhere to go.
        assertFalse(NotebookMoveRules.canMove(false, "w1", all))
        assertFalse(NotebookMoveRules.canMove(true, "w1", all.filter { it.id == "w1" || it.id == "w3" }))
    }

    @Test
    fun theConfirmStepSaysWhatTheMoveChanges() {
        val none = plan()
        assertTrue(NotebookMoveText.effects(none, "Second", "First").isEmpty())
        assertEquals("All its sections, pages and attachments move with it.", NotebookMoveText.whatMoves(none))
        assertEquals("All its sections, pages, attachments and its task move with it.", NotebookMoveText.whatMoves(plan(movedTasks = 1)))
        assertEquals("All its sections, pages, attachments and its 4 tasks move with it.", NotebookMoveText.whatMoves(plan(movedTasks = 4)))

        val tasks = (1..7).map { UnassignedTask("t$it", if (it == 2) "" else "Task $it", "Ana") }
        val full = plan(removedAccess = listOf("Ana", "Ben"), teams = listOf("Design"), unassigned = tasks, droppedTags = listOf("Waiting", "Blocked"), taskTeams = 2, shared = true)
        val e = NotebookMoveText.effects(full, "Second", "First")
        assertEquals(
            listOf(
                "Losing access:" to "Ana, Ben aren’t in Second.",
                "Team access removed:" to "Design (teams stay in First).",
                null to "It’s shared with the whole workspace: everyone in Second will be able to open it.",
                "7 tasks unassigned:" to "“Task 1” (Ana), “Untitled” (Ana), “Task 3” (Ana), “Task 4” (Ana), “Task 5” (Ana), and 2 more",
                "Tags removed from tasks" to "(Second has no tag of that name): Waiting, Blocked",
                null to "2 tasks lose their team.",
            ),
            e,
        )
        val one = NotebookMoveText.effects(plan(removedAccess = listOf("Ana"), teams = listOf("Design"), unassigned = tasks.take(1), taskTeams = 1), "Second", null)
        assertEquals("Ana isn’t in Second.", one[0].second)
        assertEquals("Design (teams stay in the old workspace).", one[1].second)
        assertEquals("1 task unassigned:" to "“Task 1” (Ana)", one[2])
        assertEquals("1 task loses its team.", one[3].second)
    }

    @Test
    fun theToastSaysWhereItWentAndWhoLostAccess() {
        assertEquals("Moved “Home” to Second", NotebookMoveText.moved("Home", "Second", 0))
        assertEquals("Moved “Home” to Second; 1 person no longer has access", NotebookMoveText.moved("Home", "Second", 1))
        assertEquals("Moved “Home” to Second; 3 people no longer have access", NotebookMoveText.moved("Home", "Second", 3))
    }

    @Test
    fun anOlderServerIsSaidPlainly() {
        assertEquals(NotebookMoveText.OLD_SERVER, NotebookMoveRules.message(404, null, "Not found"))
        assertEquals("Not allowed", NotebookMoveRules.message(403, "forbidden", "Not allowed"))
        assertEquals("Not found", NotebookMoveRules.message(404, "not_found", "Not found"))
        assertEquals("Could not move the notebook.", NotebookMoveRules.message(null, null, " "))
    }

    @Test
    fun pickingAWorkspaceOnlyAsksWhatWouldChange() {
        val m = model()
        m.pages.open(TreeDialog.MoveNotebook("n2"))
        m.pages.planNotebookMove("n2", "w2")
        assertEquals(listOf("n2>w2:dry"), backend.moves)
        val s = m.state.value
        assertEquals("w2", s.pages.notebookMove?.workspaceId)
        assertEquals(listOf("Ana"), s.pages.notebookMove?.plan?.removedAccess)
        assertEquals("w1", s.workspaceOfNotebook("n2"))
        assertFalse(s.pages.busy)
        // Back: the picker again, nothing moved.
        m.pages.backFromNotebookMove()
        assertNull(m.state.value.pages.notebookMove)
        assertTrue(m.state.value.pages.dialog is TreeDialog.MoveNotebook)
        assertEquals(listOf("n2>w2:dry"), backend.moves)
    }

    @Test
    fun confirmingMovesItWithItsSectionsAndPages() {
        val m = model()
        m.pages.open(TreeDialog.MoveNotebook("n2"))
        m.pages.planNotebookMove("n2", "w2")
        m.pages.moveNotebookToWorkspace("n2", "w2")
        assertEquals(listOf("n2>w2:dry", "n2>w2:real"), backend.moves)
        val s = m.state.value
        assertNull(s.pages.dialog)
        assertNull(s.pages.notebookMove)
        assertEquals("w2", s.workspaceOfNotebook("n2"))
        assertEquals("w1", s.workspaceOfNotebook("n1"))
        // Still one notebook of that id in the combined tree, with its section and page.
        assertEquals(1, s.tree!!.notebooks.count { it.id == "n2" })
        assertTrue(s.tree!!.sections.any { it.id == "s2" })
        assertTrue(s.tree!!.pages.any { it.id == "p2" })
        assertEquals("Moved “Home” to Second; 1 person no longer has access", s.notice)
    }

    @Test
    fun theOpenNotebookStaysOpenAndTheFocusFollowsIt() {
        val m = model()
        m.selectNotebook("n2")
        assertEquals("w1", m.state.value.workspaceId)
        m.pages.moveNotebookToWorkspace("n2", "w2")
        assertEquals("n2", m.state.value.notebookId)
        assertEquals("w2", m.state.value.workspaceId)
    }

    @Test
    fun aRefusedMoveKeepsTheConfirmStepWithTheReason() {
        val m = model()
        m.pages.open(TreeDialog.MoveNotebook("n2"))
        m.pages.planNotebookMove("n2", "w2")
        backend.fail = BackendError.Other("You can't add notebooks there.", 403, "forbidden")
        m.pages.moveNotebookToWorkspace("n2", "w2")
        val s = m.state.value
        assertEquals("You can't add notebooks there.", s.pages.error)
        assertEquals("w2", s.pages.notebookMove?.workspaceId)
        assertFalse(s.pages.busy)
        assertEquals("w1", s.workspaceOfNotebook("n2"))
    }

    @Test
    fun aServerFromBeforeTheCallSaysSoInThePicker() {
        val m = model()
        m.pages.open(TreeDialog.MoveNotebook("n2"))
        backend.fail = BackendError.Other("Not found", 404, null)
        m.pages.planNotebookMove("n2", "w2")
        assertEquals(NotebookMoveText.OLD_SERVER, m.state.value.pages.error)
        assertNull(m.state.value.pages.notebookMove)
        assertTrue(m.state.value.pages.dialog is TreeDialog.MoveNotebook)
    }
}
