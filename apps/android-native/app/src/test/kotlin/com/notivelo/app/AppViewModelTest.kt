package com.notivelo.app

import com.notivelo.app.data.AppState
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.app.data.SigningOut
import com.notivelo.app.data.openTaskCounts
import com.notivelo.core.Task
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

@OptIn(ExperimentalCoroutinesApi::class)
class AppViewModelTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FakeBackend
    private lateinit var store: MemoryStore

    private val tree1 = Tree(
        notebooks = listOf(notebook("nb1", "One", 1.0), notebook("nb0", "Zero", 0.0)),
        sections = listOf(section("s1", "nb1", "Sec"), section("s0", "nb0", "Other")),
        pages = listOf(page("p1", "s1", "Page one")),
    )
    private val tree2 = Tree(listOf(notebook("nb2", "Two")), listOf(section("s2", "nb2")), listOf(page("p2", "s2")))

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FakeBackend().apply { trees = mapOf("w1" to tree1, "w2" to tree2) }
        store = MemoryStore()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun model() = AppViewModel(backend, store, dispatcher)

    @Test
    fun noStoredTokenShowsSignIn() {
        val vm = model()
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertEquals("https://example.test", vm.state.value.server)
        assertTrue(backend.calls.isEmpty())
    }

    @Test
    fun restoresASessionFromTheStoredToken() {
        store.refreshToken = "rt-stored"
        val vm = model()
        val s = vm.state.value
        assertEquals(Phase.SignedIn, s.phase)
        assertEquals("Demo User", s.user?.name)
        assertEquals(listOf("w1", "w2"), s.workspaces.map { it.id })
        assertEquals("w1", s.workspaceId)
        // Unified workspaces: every workspace's notebooks show together, grouped by workspace.
        assertEquals(listOf("nb1", "nb0", "nb2"), s.tree?.notebooks?.map { it.id })
        assertEquals(listOf("w1", "w2"), s.workspaceTrees.map { it.workspace.id })
        assertEquals("w2", s.notebookWs["nb2"])
        // The notebook shown is the first in the server's order.
        assertEquals("nb0", s.notebookId)
        // The refresh token rotated: the new one is stored.
        assertEquals("rt-rotated", store.refreshToken)
        assertEquals("restore:rt-stored", backend.calls.first())
    }

    @Test
    fun aRejectedTokenIsForgotten() {
        store.refreshToken = "old"
        backend.failRestore = BackendError.SignedOut
        val vm = model()
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertNull(store.refreshToken)
        assertNull(vm.state.value.error)
    }

    @Test
    fun offlineKeepsTheTokenForTheNextLaunch() {
        store.refreshToken = "keep"
        backend.failRestore = BackendError.Offline("no route")
        val vm = model()
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertEquals("keep", store.refreshToken)
        assertTrue(vm.state.value.error!!.contains("reach the server"))
    }

    @Test
    fun cachedDataStaysWhenTheServerIsUnreachable() {
        store.refreshToken = "t"
        backend.cachedWorkspaces = listOf(workspace("w2", "Cached"))
        backend.cachedTrees = mapOf("w2" to tree2)
        backend.failWorkspaces = BackendError.Offline("down")
        val vm = model()
        assertEquals(Phase.SignedIn, vm.state.value.phase)
        assertEquals("w2", vm.state.value.workspaceId)
        assertEquals(tree2, vm.state.value.tree)
    }

    @Test
    fun signInStoresTheSessionAndLoadsTheTree() {
        val vm = model()
        vm.signIn("https://other.test", " demo@example.com ", "pw")
        val s = vm.state.value
        assertEquals(Phase.SignedIn, s.phase)
        assertFalse(s.signingIn)
        assertEquals("https://other.test", store.server)
        assertEquals("rt-1", store.refreshToken)
        assertEquals("signIn:https://other.test:demo@example.com", backend.calls.first())
        assertEquals("w1", s.workspaceId)
    }

    @Test
    fun signInErrorsAreSaid() {
        val vm = model()
        vm.signIn("", "", "")
        assertEquals("Enter your email and password.", vm.state.value.error)

        backend.failSignIn = BackendError.SignedOut
        vm.signIn("", "a@b.c", "pw")
        assertEquals("Wrong email or password.", vm.state.value.error)
        assertFalse(vm.state.value.signingIn)

        backend.failSignIn = BackendError.Offline("x")
        vm.signIn("", "a@b.c", "pw")
        assertTrue(vm.state.value.error!!.contains("reach the server"))
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertNull(store.refreshToken)
    }

    @Test
    fun anEmptyServerFieldMeansProduction() {
        val vm = model()
        vm.signIn("  ", "a@b.c", "pw")
        assertEquals("signIn:https://app.notiveloapp.com:a@b.c", backend.calls.first())
    }

    @Test
    fun openingAnotherWorkspacesPageFocusesThatWorkspace() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1")
        assertEquals("p1", vm.state.value.pageId)
        assertEquals("s1", vm.state.value.sectionId)
        assertEquals("nb1", vm.state.value.notebookId)
        assertEquals("w1", vm.state.value.workspaceId)

        // No switching: the other workspace's page is in the same tree; opening it moves the focus there.
        vm.openPage("p2")
        val s = vm.state.value
        assertEquals("w2", s.workspaceId)
        assertEquals("nb2", s.notebookId)
        assertEquals("p2", s.pageId)
        assertEquals("w2", store.workspaceId)
        assertEquals(3, s.tree?.notebooks?.size)
    }

    @Test
    fun theLastWorkspaceIsRememberedAcrossLaunches() {
        store.refreshToken = "t"
        store.workspaceId = "w2"
        assertEquals("w2", model().state.value.workspaceId)
        // A stored workspace that's gone falls back to the default. (The last place, NavMemory, is cleared here: it
        // would put back the page last open in w2, which is still there.)
        store.workspaceId = "gone"
        store.navMemory = null
        assertEquals("w1", model().state.value.workspaceId)
    }

    @Test
    fun navigationDrillsDownAndBackUp() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPhoneNotebook("nb1")
        assertEquals("nb1", vm.state.value.phoneNotebookId)
        vm.openSection("s1")
        assertEquals("s1", vm.state.value.sectionId)
        vm.openPage("p1")
        assertEquals("p1", vm.state.value.pageId)

        vm.back()
        assertNull(vm.state.value.pageId)
        assertEquals("s1", vm.state.value.sectionId)
        vm.back()
        assertNull(vm.state.value.sectionId)
        assertEquals("nb1", vm.state.value.phoneNotebookId)
        vm.back()
        assertNull(vm.state.value.phoneNotebookId)
        // At the top, back does nothing.
        val before: AppState = vm.state.value
        vm.back()
        assertEquals(before, vm.state.value)
    }

    @Test
    fun signOutClearsTheSession() {
        store.refreshToken = "t"
        val vm = model()
        vm.signOut()
        assertTrue(backend.signedOut)
        assertNull(store.refreshToken)
        assertNull(store.workspaceId)
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertNull(vm.state.value.user)
        assertNull(vm.state.value.tree)
    }

    @Test
    fun signOutWithUnsentEditsOnALockedPageSaysTheyWillBeLost() {
        store.refreshToken = "t"
        backend.pending = 1
        backend.lockedLeft = true
        val vm = model()
        vm.signOut()
        assertEquals(SigningOut.Unsynced(1, locked = true), vm.state.value.signingOut)
        assertFalse(backend.signedOut)

        vm.confirmSignOut()
        assertTrue(backend.signedOut)
    }

    @Test
    fun signOutWithUnsentChangesAsksFirst() {
        store.refreshToken = "t"
        backend.pending = 2
        val vm = model()
        vm.signOut()
        assertEquals(SigningOut.Unsynced(2), vm.state.value.signingOut)
        assertEquals(Phase.SignedIn, vm.state.value.phase)
        assertFalse(backend.signedOut)

        vm.cancelSignOut()
        assertNull(vm.state.value.signingOut)
        assertEquals(Phase.SignedIn, vm.state.value.phase)
        assertFalse(backend.signedOut)

        vm.signOut()
        vm.confirmSignOut()
        assertTrue(backend.signedOut)
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertNull(vm.state.value.signingOut)
    }

    @Test
    fun signOutDoesNotAskWhenTheChangesCouldBeSent() {
        store.refreshToken = "t"
        backend.pending = 2
        backend.leftAfterSync = 0
        val vm = model()
        vm.signOut()
        assertTrue(backend.signedOut)
        assertEquals(Phase.SignedOut, vm.state.value.phase)
    }

    @Test
    fun aSessionThatExpiresMidwayEndsSignedOut() {
        store.refreshToken = "t"
        backend.failTree = BackendError.SignedOut
        val vm = model()
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertEquals("You were signed out. Sign in again.", vm.state.value.error)
        assertNull(store.refreshToken)
    }

    @Test
    fun openTaskCountsPerPage() {
        fun task(id: String, page: String?, done: Boolean) = Task(
            id = id, workspaceId = "w1", title = id, description = "", done = done, priority = 4.toUByte(),
            dueDate = null, dueTime = null, assigneeId = null, pageId = page, parentId = null, tagIds = emptyList(),
            checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
        )
        val counts = openTaskCounts(
            listOf(task("a", "p1", false), task("b", "p1", false), task("c", "p1", true), task("d", null, false), task("e", "p2", false)),
        )
        assertEquals(mapOf("p1" to 2, "p2" to 1), counts)
    }

    private fun aTask(id: String, done: Boolean = false) = Task(
        id = id, workspaceId = "w1", title = id, description = "", done = done, priority = 4.toUByte(),
        dueDate = null, dueTime = null, assigneeId = "u1", pageId = "p1", parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
    )

    @Test
    fun ticksATaskAtOnceAndKeepsTheServersAnswer() {
        store.refreshToken = "t"
        backend.tasks = listOf(aTask("a"), aTask("b"))
        val vm = model()
        assertEquals(2, vm.state.value.taskCounts["p1"])
        vm.toggleTask("a")
        assertEquals(listOf("a" to true), backend.doneCalls)
        assertTrue(vm.state.value.tasks.first { it.id == "a" }.done)
        assertEquals(1, vm.state.value.taskCounts["p1"])
        // Unticking again.
        backend.tasks = vm.state.value.tasks
        vm.toggleTask("a")
        assertFalse(vm.state.value.tasks.first { it.id == "a" }.done)
    }

    @Test
    fun tickingATaskShowsItsSubtasksAsTheServerHasThem() {
        store.refreshToken = "t"
        backend.tasks = listOf(aTask("a"), aTask("a1").copy(parentId = "a"), aTask("b"))
        val vm = model()
        // The server completes the open subtasks with their parent.
        backend.tasks = listOf(aTask("a", done = true), aTask("a1", done = true).copy(parentId = "a"), aTask("b"))
        vm.toggleTask("a")
        assertTrue(vm.state.value.tasks.first { it.id == "a" }.done)
        assertTrue(vm.state.value.tasks.first { it.id == "a1" }.done)
        assertFalse(vm.state.value.tasks.first { it.id == "b" }.done)
    }

    @Test
    fun aRefusedTickPutsTheTaskBackAndSaysSo() {
        store.refreshToken = "t"
        backend.tasks = listOf(aTask("a"))
        val vm = model()
        backend.failSetDone = BackendError.Offline("down")
        vm.toggleTask("a")
        assertFalse(vm.state.value.tasks.first { it.id == "a" }.done)
        assertEquals("Could not update the task.", vm.state.value.notice)
        vm.clearNotice()
        assertNull(vm.state.value.notice)
    }

    @Test
    fun aPageIsOpenLiveOnlyWhileItIsChosen() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1")
        assertEquals(listOf("p1"), backend.openedPages)
        assertEquals("p1", vm.state.value.page?.pageId)
        vm.back()
        assertEquals(listOf("p1"), backend.closedPages)
        assertNull(vm.state.value.page)
    }

    @Test
    fun aBoxIsEditedThroughASessionOnTheLivePage() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1")
        vm.startEditing("b1", 12f, 30f)
        val editing = vm.state.value.page?.editing
        assertEquals("b1", editing?.boxId)
        assertEquals(12f, editing?.tapX)
        assertEquals(listOf("b1@w1"), backend.openedBoxes)
        // Another box replaces it, and the first session is closed.
        vm.startEditing("b2")
        assertEquals("b2", vm.state.value.page?.editing?.boxId)
        assertTrue(backend.engines[0].closed)
        vm.stopEditing()
        assertNull(vm.state.value.page?.editing)
        assertTrue(backend.engines[1].closed)
    }

    @Test
    fun leavingThePageClosesTheBoxSession() {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1")
        vm.startEditing("b1")
        vm.back()
        assertTrue(backend.engines[0].closed)
        assertNull(vm.state.value.page)
    }

    @Test
    fun taskViewsAreChosenFromTheTab() {
        store.refreshToken = "t"
        val vm = model()
        vm.goTasks()
        assertEquals(com.notivelo.app.data.Tab.Tasks, vm.state.value.tab)
        vm.selectTaskList(com.notivelo.app.data.TaskList.Upcoming)
        vm.setEveryone(true)
        assertEquals(com.notivelo.app.data.TaskList.Upcoming, vm.state.value.taskList)
        assertTrue(vm.state.value.everyone)
        vm.openTask("a")
        assertEquals("a", vm.state.value.taskDetailId)
        vm.goNotes()
        assertEquals(com.notivelo.app.data.Tab.Notes, vm.state.value.tab)
    }

    // Boxes and page undo

    private fun livePage(): AppViewModel {
        store.refreshToken = "t"
        val vm = model()
        vm.openPage("p1")
        return vm
    }

    @Test
    fun aTapOnEmptyCanvasMakesABoxInFrontAndEditsIt() {
        val vm = livePage()
        vm.createBox(10.0, 20.0)
        assertEquals(listOf("create 10,20 w=360 z=1"), backend.pageCalls)
        assertEquals("nb", vm.state.value.page?.editing?.boxId)
        assertEquals(listOf("nb@w1"), backend.openedBoxes)
        assertTrue(vm.state.value.page!!.rev > 0)
    }

    @Test
    fun creatingABoxLeavesTheEmptyOneYouWereIn() {
        val vm = livePage()
        backend.editorText = ""
        vm.startEditing("b1")
        backend.editorText = "hi"
        vm.createBox(0.0, 0.0)
        assertTrue(backend.engines[0].closed)
        assertEquals(listOf("delete b1", "create 0,0 w=360 z=1"), backend.pageCalls)
        assertEquals("nb", vm.state.value.page?.editing?.boxId)
    }

    @Test
    fun aRefusedBoxSaysSo() {
        val vm = livePage()
        backend.failBox = BackendError.Other("no")
        vm.createBox(1.0, 2.0)
        assertEquals("Could not add a text box.", vm.state.value.notice)
        assertNull(vm.state.value.page?.editing)
    }

    @Test
    fun movesAndResizesGoToTheCoreOnce() {
        val vm = livePage()
        vm.moveBox("b1", 30.0, 60.0)
        vm.resizeBox("b1", 480.0)
        assertEquals(listOf("move b1 30,60", "resize b1 480"), backend.pageCalls)
    }

    @Test
    fun anEmptyBoxGoesWhenEditingEnds() {
        val vm = livePage()
        backend.editorText = ""
        vm.startEditing("b1")
        vm.stopEditing()
        assertEquals(listOf("delete b1"), backend.pageCalls)
        assertTrue(backend.engines[0].closed)
        assertNull(vm.state.value.page?.editing)
    }

    @Test
    fun aBoxWithTextStaysAndThePagesDocumentIsNeverDropped() {
        val vm = livePage()
        vm.startEditing("b1")
        vm.stopEditing()
        backend.editorText = ""
        vm.startEditing("default")
        vm.stopEditing()
        assertTrue(backend.pageCalls.isEmpty())
    }

    @Test
    fun anEmptyBoxGoesWhenThePageIsLeft() {
        val vm = livePage()
        backend.editorText = ""
        vm.startEditing("b1")
        vm.back()
        assertEquals(listOf("delete b1"), backend.pageCalls)
        assertTrue(backend.engines[0].closed)
    }

    @Test
    fun undoAndRedoAreThePagesOwnAndTheButtonsFollowTheStack() {
        val vm = livePage()
        assertFalse(vm.state.value.page!!.canUndo)
        backend.canUndo = true
        vm.pageEdited()
        assertTrue(vm.state.value.page!!.canUndo)
        assertFalse(vm.state.value.page!!.canRedo)
        // While a box is edited, undo is still the page's (one stack across text, ink and boxes).
        vm.startEditing("b1")
        backend.canUndo = false
        backend.canRedo = true
        vm.undoPage()
        assertEquals(listOf("undo"), backend.pageCalls)
        assertFalse(vm.state.value.page!!.canUndo)
        assertTrue(vm.state.value.page!!.canRedo)
        vm.redoPage()
        assertEquals(listOf("undo", "redo"), backend.pageCalls)
        // The box's own session is not asked to undo.
        assertFalse(backend.engines[0].calls.contains("undo"))
    }

    // Task edits

    private val today = java.time.LocalDate.of(2026, 11, 21)

    private fun withTasks(vararg t: Task): AppViewModel {
        store.refreshToken = "t"
        backend.tasks = t.toList()
        return AppViewModel(backend, store, dispatcher) { today }
    }

    @Test
    fun taskExtrasComeWithTheWorkspace() {
        val a = aTask("a")
        backend.details = listOf(detailOf(a, team = "tm"))
        backend.teams = listOf(com.notivelo.core.TaskTeam("tm", "Staff", "#0ea5e9", null, emptyList()))
        backend.tags = listOf(com.notivelo.core.TaskTag("g", "launch", "#8b5cf6"))
        val vm = withTasks(a)
        assertEquals("tm", vm.state.value.details["a"]?.teamId)
        assertEquals(listOf("Staff"), vm.state.value.teams.map { it.name })
        assertEquals(listOf("launch"), vm.state.value.tags.map { it.name })
    }

    @Test
    fun anEditShowsAtOnceAndKeepsTheServersAnswer() {
        val vm = withTasks(aTask("a"))
        vm.updateTask("a", com.notivelo.core.TaskChanges(title = "Renamed", priority = 1.toUByte()))
        assertEquals("a", backend.updates.single().first)
        val t = vm.state.value.tasks.single()
        assertEquals("Renamed", t.title)
        assertEquals(1, t.priority.toInt())
        assertEquals("Renamed", vm.state.value.details["a"]?.title)
    }

    @Test
    fun aRefusedEditPutsTheTaskBack() {
        val vm = withTasks(aTask("a"))
        backend.failUpdate = BackendError.Other("403")
        vm.updateTask("a", com.notivelo.core.TaskChanges(title = "Renamed"))
        assertEquals("a", vm.state.value.tasks.single().title)
        assertEquals("Could not update the task.", vm.state.value.notice)
    }

    @Test
    fun aTimeOnADatelessTaskAlsoSetsTodayAndARuleItsFirstDate() {
        val vm = withTasks(aTask("a"), aTask("b"))
        vm.updateTask("a", com.notivelo.core.TaskChanges(dueTime = "09:30"))
        assertEquals("2026-11-21", backend.updates[0].second.dueDate)
        vm.updateTask("b", com.notivelo.core.TaskChanges(recurrence = com.notivelo.core.TaskRecurrence(freq = "week", interval = 1u)))
        assertEquals("first:2026-11-21", backend.updates[1].second.dueDate)
        assertEquals("2026-11-21", vm.state.value.tasks.first { it.id == "a" }.dueDate)
    }

    @Test
    fun deletingATaskTakesItsSubtasksAndClosesTheDetail() {
        val vm = withTasks(aTask("a"), aTask("b").copy(parentId = "a"), aTask("c"))
        vm.openTask("a")
        vm.deleteTask("a")
        assertEquals(listOf("a"), backend.deleted)
        assertEquals(listOf("c"), vm.state.value.tasks.map { it.id })
        assertNull(vm.state.value.taskDetailId)
    }

    @Test
    fun aRefusedDeleteBringsTheTaskBack() {
        val vm = withTasks(aTask("a"))
        backend.failDelete = BackendError.Offline("down")
        vm.deleteTask("a")
        assertEquals(listOf("a"), vm.state.value.tasks.map { it.id })
        assertEquals("Could not delete the task.", vm.state.value.notice)
    }

    @Test
    fun quickAddOpensWithTheGroupsDateAndAddsTheTask() {
        val vm = withTasks(aTask("a"))
        vm.newTask("2026-11-22")
        assertEquals("2026-11-22", vm.state.value.quickAdd?.dueDate)
        vm.addQuickTask("Call Sam")
        assertEquals(listOf("Call Sam|2026-11-21|2026-11-22"), backend.quickAdds)
        assertNull(vm.state.value.quickAdd)
        assertEquals(listOf("a", "new-1"), vm.state.value.tasks.map { it.id })
        // A blank line adds nothing.
        vm.newTask()
        vm.addQuickTask("   ")
        assertEquals(1, backend.quickAdds.size)
        vm.closeQuickAdd()
        assertNull(vm.state.value.quickAdd)
    }

    @Test
    fun quickAddOnAnOpenPagePutsTheTaskOnIt() {
        val vm = withTasks(aTask("a"))
        vm.openPage("p1")
        // Q or the palette's New task with a page open: the task goes on that page (commands.tsx openQuickAdd({ pageId })).
        vm.newTask()
        assertEquals("p1", vm.state.value.quickAdd?.pageId)
        vm.closeQuickAdd()
        // Off Notes it is a standalone task.
        vm.goTasks()
        vm.newTask()
        assertNull(vm.state.value.quickAdd?.pageId)
        // A group's Add task never goes on a page.
        vm.newTaskIn(com.notivelo.app.data.QuickAddState(dueDate = "2026-11-22", assigneeId = "sam", teamId = "tm", pageId = "p1"))
        assertNull(vm.state.value.quickAdd?.pageId)
        assertEquals("sam", vm.state.value.quickAdd?.assigneeId)
    }

    @Test
    fun aSubtaskIsAddedUnderItsParent() {
        val vm = withTasks(aTask("a"))
        vm.addSubtask("a", "  Step one ")
        assertEquals(listOf("a|Step one"), backend.subtasks)
        assertEquals("a", vm.state.value.tasks.last().parentId)
        // No @person in the line: it goes to the parent's assignee.
        assertEquals(listOf<String?>("u1"), backend.subtaskAssignees)
    }

    // Images, files and ink

    private class Hooks : com.notivelo.app.data.MediaHooks {
        val remembered = mutableListOf<String>()
        val saved = mutableListOf<String>()
        override fun saveForOpen(name: String, mime: String, bytes: ByteArray) =
            com.notivelo.app.data.OpenFile("/cache/open/$name", name, mime).also { saved += "$name|$mime|${bytes.size}" }

        var forgotten = 0
        override fun remember(src: String, bytes: ByteArray) {
            remembered += "$src|${bytes.size}"
        }

        override fun forgetAll() {
            forgotten++
        }
    }

    @Test
    fun signOutDeletesTheCachedPictures() {
        val hooks = Hooks()
        val vm = mediaModel(hooks)
        assertEquals(0, hooks.forgotten)
        vm.signOut()
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertEquals(1, hooks.forgotten)
    }

    @Test
    fun aSessionTheServerEndedDeletesTheCachedPictures() {
        val hooks = Hooks()
        store.refreshToken = "t"
        backend.failTree = BackendError.SignedOut
        val vm = AppViewModel(backend, store, dispatcher, media = hooks)
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertTrue(hooks.forgotten > 0)
    }

    private fun mediaModel(hooks: Hooks): AppViewModel {
        store.refreshToken = "t"
        val vm = AppViewModel(backend, store, dispatcher, media = hooks)
        vm.openPage("p1")
        return vm
    }

    @Test
    fun anUploadedPictureIsInsertedIntoTheEditedBoxAndKeptForDrawing() {
        val hooks = Hooks()
        val vm = mediaModel(hooks)
        vm.startEditing("b1")
        vm.pickMedia(com.notivelo.app.media.MediaKind.Image)
        assertEquals(com.notivelo.app.media.MediaKind.Image, vm.state.value.pickRequest)
        vm.clearPickRequest()
        assertNull(vm.state.value.pickRequest)
        vm.uploadMedia(com.notivelo.app.media.PickedFile("pic.png", byteArrayOf(1, 2, 3, 4)))
        assertEquals(listOf("w1|p1|pic.png|4"), backend.uploads)
        assertEquals(listOf("command:insertImage:{\"src\":\"/uploads/abc.png\",\"alt\":\"pic.png\"}"), backend.engines[0].calls.filter { it.startsWith("command:") })
        assertEquals(listOf("/uploads/abc.png|4"), hooks.remembered)
        assertNull(vm.state.value.notice)
    }

    @Test
    fun aNonImageFileBecomesAFileCard() {
        val vm = mediaModel(Hooks())
        backend.uploaded = com.notivelo.app.data.Uploaded("/uploads/x.pdf", "Plan \"v2\".pdf", "application/pdf", 1234)
        vm.startEditing("b1")
        vm.uploadMedia(com.notivelo.app.media.PickedFile("Plan.pdf", byteArrayOf(1)))
        assertEquals(
            listOf("command:insertFile:{\"url\":\"/uploads/x.pdf\",\"name\":\"Plan \\\"v2\\\".pdf\",\"size\":1234,\"mime\":\"application/pdf\"}"),
            backend.engines[0].calls.filter { it.startsWith("command:") },
        )
    }

    @Test
    fun uploadNeedsAnEditedBoxAndReportsRefusals() {
        val vm = mediaModel(Hooks())
        vm.pickMedia(com.notivelo.app.media.MediaKind.File)
        assertEquals("Tap into a text box first.", vm.state.value.notice)
        assertNull(vm.state.value.pickRequest)
        vm.uploadMedia(com.notivelo.app.media.PickedFile("a.txt", byteArrayOf(1)))
        assertTrue(backend.uploads.isEmpty())
        vm.startEditing("b1")
        backend.failUpload = BackendError.Other("“big.zip” is larger than 25 MB")
        vm.uploadMedia(com.notivelo.app.media.PickedFile("big.zip", byteArrayOf(1)))
        assertEquals("“big.zip” is larger than 25 MB", vm.state.value.notice)
        backend.failUpload = BackendError.Offline("down")
        vm.uploadMedia(com.notivelo.app.media.PickedFile("a.png", byteArrayOf(1)))
        assertEquals("You're offline. Nothing was uploaded.", vm.state.value.notice)
        vm.uploadMedia(null)
        assertEquals("Could not read that file.", vm.state.value.notice)
    }

    @Test
    fun aFileCardIsDownloadedAndHandedToTheActivity() {
        val hooks = Hooks()
        val vm = mediaModel(hooks)
        vm.openMedia("/uploads/x.pdf", "Plan.pdf", "")
        assertEquals(listOf("/uploads/x.pdf"), backend.downloads)
        assertEquals(listOf("Plan.pdf|application/pdf|3"), hooks.saved)
        assertEquals(com.notivelo.app.data.OpenFile("/cache/open/Plan.pdf", "Plan.pdf", "application/pdf"), vm.state.value.openFile)
        vm.clearOpenFile()
        assertNull(vm.state.value.openFile)
        // An outside address is not ours to fetch.
        vm.openMedia("https://example.com/a.png", "a.png", "image/png")
        assertEquals(1, backend.downloads.size)
    }

    @Test
    fun drawModeStopsEditingAndStrokesAreOneCallEach() {
        val vm = livePage()
        vm.startEditing("b1")
        vm.toggleDraw()
        assertTrue(vm.state.value.ink.open)
        assertNull(vm.state.value.page?.editing)
        vm.setInk(vm.state.value.ink.copy(kind = com.notivelo.app.ink.InkKind.Highlighter))
        val style = vm.state.value.ink.style()!!
        vm.addInkStroke(com.notivelo.app.ink.InkStrokeSpec(style.first, style.second, style.third, false, DoubleArray(12)))
        vm.eraseInk(floatArrayOf(1f, 2f, 3f, 4f), true)
        assertEquals(listOf("stroke tool=1 color=facc1559 w=18.0 pressure=false n=2", "erase n=2 r=8.0 partial=true"), backend.pageCalls)
        // A finger tap on text closes the bar.
        vm.startEditing("b2")
        assertFalse(vm.state.value.ink.open)
    }

    @Test
    fun theSelectToolPicksAndEditsThroughThePageAndKeepsTheNewIds() {
        val vm = livePage()
        vm.toggleDraw()
        vm.setInk(vm.state.value.ink.copy(kind = com.notivelo.app.ink.InkKind.Select))
        vm.inkApply(com.notivelo.app.ink.InkOp.Delete) // nothing picked yet: nothing happens
        assertTrue(backend.pageCalls.isEmpty())
        vm.inkLasso(floatArrayOf(0f, 0f, 10f, 0f, 10f, 10f))
        assertEquals(listOf("s1"), vm.state.value.page?.inkPick?.ids)
        vm.inkApply(com.notivelo.app.ink.InkOp.Transform(floatArrayOf(1f, 0f, 0f, 1f, 5f, 6f)))
        // Strokes are immutable: the edit's new id is the selection now.
        assertEquals(listOf("lasso n=3", "ink Transform s1"), backend.pageCalls)
        assertEquals(listOf("s2"), vm.state.value.page?.inkPick?.ids)
        assertEquals(5f, vm.state.value.page?.inkPick?.frame?.minX)
        vm.inkApply(com.notivelo.app.ink.InkOp.Delete)
        assertFalse(vm.state.value.page?.inkPick?.any == true)
        // Leaving the tool drops a pick.
        vm.inkLasso(floatArrayOf(0f, 0f, 1f, 1f))
        vm.setInk(vm.state.value.ink.copy(kind = com.notivelo.app.ink.InkKind.Pen))
        assertEquals(0, vm.state.value.page?.inkPick?.ids?.size)
    }

    // Whole boxes (b3 editor): copy, cut, paste, duplicate, delete

    @Test
    fun copyThenPasteGoesThroughTheBoxClipboard() {
        com.notivelo.app.edit.BoxClipboard.clear()
        val vm = livePage()
        vm.pasteBoxes(null, null)
        assertTrue(backend.pageCalls.isEmpty())
        vm.copyBoxes(listOf("b1", "b2"), cut = false)
        assertEquals("{\"boxes\":[\"b1\",\"b2\"]}", com.notivelo.app.edit.BoxClipboard.json)
        vm.pasteBoxes(120.0, 300.0)
        vm.pasteBoxes(null, null)
        assertEquals(
            listOf("clip b1,b2", "paste {\"boxes\":[\"b1\",\"b2\"]} at 120,300", "paste {\"boxes\":[\"b1\",\"b2\"]} at null,null"),
            backend.pageCalls,
        )
        com.notivelo.app.edit.BoxClipboard.clear()
    }

    @Test
    fun cutCopiesThenRemovesEachBox() {
        com.notivelo.app.edit.BoxClipboard.clear()
        val vm = livePage()
        vm.copyBoxes(listOf("b1"), cut = true)
        assertEquals(listOf("clip b1", "remove b1"), backend.pageCalls)
        assertTrue(com.notivelo.app.edit.BoxClipboard.canPaste)
        com.notivelo.app.edit.BoxClipboard.clear()
    }

    @Test
    fun duplicateAndDeleteBoxes() {
        val vm = livePage()
        vm.duplicateBoxes(listOf("b1"))
        vm.deleteBoxes(listOf("b1", "b2"))
        vm.deleteBoxes(emptyList())
        // duplicate = the clip pasted again (with copies of its tasks); a delete reads the boxes' tasks first (Mac audit #3, #4)
        assertEquals(listOf("clip b1", "paste {\"boxes\":[\"b1\"]} at null,null", "clip b1,b2", "remove b1", "remove b2"), backend.pageCalls)
    }

    @Test
    fun aRefusedCopySaysSoAndKeepsTheOldClip() {
        com.notivelo.app.edit.BoxClipboard.clear()
        val vm = livePage()
        backend.failBox = BackendError.Other("no")
        vm.copyBoxes(listOf("b1"), cut = true)
        assertEquals("Could not cut the boxes.", vm.state.value.notice)
        assertNull(com.notivelo.app.edit.BoxClipboard.json)
    }

    // Page title and icon (b3 editor)

    private fun pageMeta(vm: AppViewModel, id: String) = vm.state.value.tree?.pages?.first { it.id == id }

    @Test
    fun renamingAPageShowsAtOnceAndAsksTheServer() {
        val vm = livePage()
        vm.renamePage("p1", "Plans")
        assertEquals("Plans", pageMeta(vm, "p1")?.title)
        assertEquals(listOf("rename p1 Plans"), backend.pageMetaCalls)
        vm.setPageIcon("p1", "🚀")
        assertEquals("🚀", pageMeta(vm, "p1")?.icon)
        vm.setPageIcon("p1", null)
        assertNull(pageMeta(vm, "p1")?.icon)
        assertEquals(listOf("rename p1 Plans", "icon p1 🚀", "icon p1 null"), backend.pageMetaCalls)
    }

    @Test
    fun aRefusedRenameSaysSoAndPutsTheTitleBack() {
        val vm = livePage()
        backend.failPageMeta = BackendError.Other("no")
        vm.renamePage("p1", "Plans")
        assertEquals("Could not rename the page.", vm.state.value.notice)
        assertEquals("Page one", pageMeta(vm, "p1")?.title)
    }

    // Templates on an empty page (b3 editor)

    @Test
    fun aBuiltinTemplateGoesInAndKeepsAnExistingTitle() {
        val vm = livePage()
        vm.useBuiltinTemplate("meeting")
        assertEquals(listOf("template canvas true"), backend.pageCalls)
        // "Page one" has a title: only the icon is set.
        assertEquals(listOf("icon p1 🤝"), backend.pageMetaCalls)
        assertEquals("Started from Meeting notes", vm.state.value.notice)
        vm.useBuiltinTemplate("nope")
        assertEquals(1, backend.pageCalls.size)
    }

    @Test
    fun aSavedTemplateIsUsedThenInserted() {
        val vm = livePage()
        vm.useTemplate("t9")
        assertEquals("use t9 p1", backend.pageMetaCalls.first())
        assertEquals(listOf("template canvas true"), backend.pageCalls)
        assertEquals("Started from template", vm.state.value.notice)
    }

    @Test
    fun savedTemplatesLoadForTheWorkspace() {
        val vm = livePage()
        vm.loadTemplates()
        assertEquals("w1", com.notivelo.app.ui.page.SavedTemplates.workspaceId)
        assertTrue(com.notivelo.app.ui.page.SavedTemplates.list.isEmpty())
    }

    @Test
    fun pageColourAndRuleLinesGoToTheLivePage() {
        val vm = livePage()
        vm.setPageSettings("blue", null)
        vm.setPageSettings(null, "grid")
        assertEquals(listOf("settings blue null", "settings null grid"), backend.pageCalls)
    }

    @Test
    fun backlinksLoadForThePage() {
        val vm = livePage()
        backend.backlinks = listOf(com.notivelo.core.BacklinkInfo("p9", "Plans", null, "Work", "Notes", "2026-11-30T10:00:00Z"))
        vm.loadBacklinks("p1")
        assertEquals("p1", com.notivelo.app.ui.page.PageBacklinks.pageId)
        assertEquals(listOf("p9"), com.notivelo.app.ui.page.PageBacklinks.list.map { it.pageId })
    }
}
