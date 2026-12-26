package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.pages.DeletePageRules
import com.notivelo.app.ui.pages.DeleteUndo
import com.notivelo.app.ui.pages.Favourites
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.TreeColors
import com.notivelo.app.ui.pages.TreeDialog
import com.notivelo.app.ui.pages.TreeRules
import com.notivelo.core.NewNotebook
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

/** Keeps a tree in memory and edits it as the server would (enough to see the app read it back). */
class TreeBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val calls = mutableListOf<String>()
    var fail: BackendError? = null
    private var next = 1

    private fun tree(): Tree = base.trees["w1"]!!
    private fun put(t: Tree) { base.trees = base.trees + ("w1" to t) }
    private fun check(call: String) {
        calls += call
        fail?.let { throw it }
    }

    override fun createNotebook(workspaceId: String, name: String, color: String?, visibility: String?): NewNotebook {
        check("createNotebook:$name")
        val id = "nb${next++}"
        val sid = "s${next++}"
        put(tree().copy(notebooks = tree().notebooks + notebook(id, name), sections = tree().sections + section(sid, id, "General")))
        return NewNotebook(id, sid)
    }

    override fun createSection(notebookId: String, name: String, parentId: String?, color: String?): String {
        check("createSection:$notebookId:$parentId:$name")
        val id = "s${next++}"
        put(tree().copy(sections = tree().sections + section(id, notebookId, name, parent = parentId)))
        return id
    }

    override fun createPage(sectionId: String, title: String?): String {
        check("createPage:$sectionId:${title ?: "-"}")
        val id = "p${next++}"
        put(tree().copy(pages = tree().pages + page(id, sectionId, title ?: "")))
        return id
    }

    override fun renameSection(sectionId: String, name: String) {
        check("renameSection:$sectionId:$name")
        put(tree().copy(sections = tree().sections.map { if (it.id == sectionId) it.copy(name = name) else it }))
    }

    override fun setSectionColor(sectionId: String, color: String) {
        check("sectionColor:$sectionId:$color")
        put(tree().copy(sections = tree().sections.map { if (it.id == sectionId) it.copy(color = color) else it }))
    }

    override fun setNotebookVisibility(notebookId: String, visibility: String): Int {
        check("visibility:$notebookId:$visibility")
        put(tree().copy(notebooks = tree().notebooks.map { if (it.id == notebookId) it.copy(visibility = visibility) else it }))
        return 2
    }

    override fun renamePage(pageId: String, title: String) {
        check("renamePage:$pageId:$title")
        put(tree().copy(pages = tree().pages.map { if (it.id == pageId) it.copy(title = title) else it }))
    }

    override fun deletePage(pageId: String, keepOpenTasks: Boolean) {
        check(if (keepOpenTasks) "deletePage:$pageId:keepOpenTasks" else "deletePage:$pageId")
        put(tree().copy(pages = tree().pages.filter { it.id != pageId }))
    }

    /** The server is reachable: deletes go to the Trash at once, and come back from it. */
    var direct = false
    private val trashedPages = mutableListOf<com.notivelo.core.PageMeta>()

    override fun deleteNow(kind: com.notivelo.core.TrashKind, id: String, keepOpenTasks: Boolean): Boolean {
        if (!direct || kind != com.notivelo.core.TrashKind.PAGE) return false
        check("deleteNow:$id")
        trashedPages += tree().pages.filter { it.id == id }
        put(tree().copy(pages = tree().pages.filter { it.id != id }))
        return true
    }

    override fun restoreFromTrash(workspaceId: String, kind: com.notivelo.core.TrashKind, id: String): String? {
        check("restore:$workspaceId:$id")
        put(tree().copy(pages = tree().pages + trashedPages.filter { it.id == id }))
        trashedPages.removeAll { it.id == id }
        return null
    }

    override fun copyPage(pageId: String, sectionId: String?): String {
        check("copyPage:$pageId:$sectionId")
        val id = "p${next++}"
        val src = tree().pages.first { it.id == pageId }
        put(tree().copy(pages = tree().pages + src.copy(id = id, sectionId = sectionId ?: src.sectionId, title = src.title + " (copy)")))
        return id
    }

    override fun movePage(pageId: String, sectionId: String?, index: Int?) {
        check("movePage:$pageId:$sectionId")
        put(tree().copy(pages = tree().pages.map { if (it.id == pageId) it.copy(sectionId = sectionId ?: it.sectionId) else it }))
    }

    override fun moveSection(sectionId: String, notebookId: String, parentId: String?, index: Int?) {
        check("moveSection:$sectionId:$notebookId:$parentId")
        put(tree().copy(sections = tree().sections.map { if (it.id == sectionId) it.copy(notebookId = notebookId, parentId = parentId) else it }))
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class TreeEditsTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: TreeBackend

    private val tree = Tree(
        notebooks = listOf(notebook("n1", "Work", 0.0), notebook("n2", "Home", 1.0)),
        sections = listOf(
            section("s1", "n1", "Inbox"),
            section("s2", "n1", "Projects", position = 1.0),
            section("s3", "n1", "Q4", parent = "s2"),
            section("s4", "n1", "Deep", parent = "s3"),
            section("s5", "n2", "Chores"),
        ),
        pages = listOf(page("p1", "s1", "Hello"), page("p2", "s1", "")),
    )

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = TreeBackend()
        backend.base.trees = mapOf("w1" to tree)
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun namesAreOneToHundredCharactersExceptPageTitles() {
        assertFalse(TreeRules.nameOk(NodeKind.Section, "  "))
        assertTrue(TreeRules.nameOk(NodeKind.Section, " Plans "))
        assertFalse(TreeRules.nameOk(NodeKind.Notebook, "x".repeat(101)))
        assertTrue(TreeRules.nameOk(NodeKind.Page, ""))
        assertFalse(TreeRules.nameOk(NodeKind.Page, "x".repeat(301)))
        // a rename never saves an empty page title (the web's sidebar rename ignores one)
        assertFalse(TreeRules.renameOk(NodeKind.Page, " "))
        assertTrue(TreeRules.renameOk(NodeKind.Page, "Plans"))
        assertFalse(TreeRules.renameOk(NodeKind.Section, ""))
    }

    @Test
    fun aSectionTapOpensItsLastPageElseItsFirst() {
        val index = TreeIndex(tree)
        val inbox = index.section("s1")!!
        assertEquals("p1", TreeRules.sectionTarget(index, inbox, "p1")?.id)
        // A page no longer in the section: its first page (the untitled one sorts first).
        assertEquals("p2", TreeRules.sectionTarget(index, inbox, "gone")?.id)
        assertEquals("p2", TreeRules.sectionTarget(index, inbox, null)?.id)
        // No pages: the section's own screen.
        assertNull(TreeRules.sectionTarget(index, index.section("s5")!!, null))
    }

    @Test
    fun sectionsNestThreeLevels() {
        val index = TreeIndex(tree)
        assertEquals(1, TreeRules.sectionDepth(index, index.section("s1")!!))
        assertEquals(3, TreeRules.sectionDepth(index, index.section("s4")!!))
        assertTrue(TreeRules.canAddSubsection(index, index.section("s2")!!))
        assertTrue(TreeRules.canAddSubsection(index, index.section("s3")!!))
        assertFalse(TreeRules.canAddSubsection(index, index.section("s4")!!))
    }

    @Test
    fun aSectionCannotMoveIntoItselfOrPastThreeLevels() {
        val index = TreeIndex(tree)
        val t = TreeRules.targets(index, NodeKind.Section, "s2")
        // Its own subtree is not offered; the other notebook is.
        assertTrue(t.none { it.sectionId == "s2" || it.sectionId == "s3" || it.sectionId == "s4" })
        assertTrue(t.any { it.notebookId == "n2" && it.sectionId == null })
        // Projects holds Q4 > Deep (two levels below it), so it fits only at the top of a notebook, under no section.
        assertFalse(t.first { it.sectionId == "s1" }.enabled)
        assertFalse(t.first { it.sectionId == "s5" }.enabled)
    }

    @Test
    fun aLeafSectionCanGoUnderASecondLevelSection() {
        val index = TreeIndex(tree)
        val t = TreeRules.targets(index, NodeKind.Section, "s5")
        assertTrue(t.first { it.sectionId == "s1" }.enabled)
        assertTrue(t.first { it.sectionId == "s2" }.enabled)
        // Under Q4 (depth 2) it would sit at 3: allowed; under Deep (depth 3) it would sit at 4: not.
        assertTrue(t.first { it.sectionId == "s3" }.enabled)
        assertFalse(t.first { it.sectionId == "s4" }.enabled)
    }

    @Test
    fun theMoveFilterLooksInTheWholePath() {
        val index = TreeIndex(tree)
        val all = TreeRules.targets(index, NodeKind.Page, "p1")
        assertEquals(all, TreeRules.filterTargets(index, all, "  "))
        // A section's path is "Notebook › Section › Sub": its notebook's and its parents' names find it too, in any case.
        val deep = all.first { it.sectionId == "s4" }
        val path = TreeRules.targetPath(index, deep)
        assertEquals(3, path.split(" › ").size - 1)
        assertTrue(path.endsWith(deep.label))
        assertEquals(listOf(deep), TreeRules.filterTargets(index, all, " ${deep.label.uppercase()} "))
        val parent = all.first { it.sectionId == "s3" }
        assertTrue(TreeRules.filterTargets(index, all, parent.label).map { it.sectionId }.containsAll(listOf("s3", "s4")))
        assertTrue(TreeRules.filterTargets(index, all, "no such place").isEmpty())
        // A notebook's own row (a section's "top level") is found by the notebook's name.
        val forSection = TreeRules.targets(index, NodeKind.Section, "s5")
        val nb = forSection.first { it.sectionId == null }
        assertEquals(nb.label, TreeRules.targetPath(index, nb))
        assertTrue(nb in TreeRules.filterTargets(index, forSection, nb.label))
    }

    @Test
    fun aPageGoesIntoAnySection() {
        val t = TreeRules.targets(TreeIndex(tree), NodeKind.Page, "p1")
        assertEquals(5, t.size)
        assertTrue(t.all { it.enabled })
    }

    @Test
    fun creatingAPageOpensIt() {
        val m = model()
        m.pages.newPage("s1")
        assertEquals(listOf("createPage:s1:-"), backend.calls)
        assertEquals(3, m.state.value.tree!!.pages.size)
        assertEquals(m.state.value.tree!!.pages.last().id, m.state.value.pageId)
        assertNull(m.state.value.pages.dialog)
    }

    @Test
    fun creatingASectionOrNotebookOpensIt() {
        val m = model()
        m.pages.create(NodeKind.Section, "n1", "s1", "  Plans ")
        assertEquals("createSection:n1:s1:Plans", backend.calls.last())
        assertEquals(m.state.value.tree!!.sections.last().id, m.state.value.sectionId)
        m.pages.create(NodeKind.Notebook, null, null, "Ideas")
        assertEquals("createNotebook:Ideas", backend.calls.last())
        assertEquals(m.state.value.tree!!.notebooks.last().id, m.state.value.notebookId)
    }

    @Test
    fun aBlankNameIsNeverSent() {
        val m = model()
        m.pages.create(NodeKind.Section, "n1", null, "   ")
        m.pages.create(NodeKind.Notebook, null, null, "")
        assertTrue(backend.calls.isEmpty())
    }

    @Test
    fun renamingChangesTheTree() {
        val m = model()
        m.pages.open(TreeDialog.Rename(NodeKind.Page, "p1"))
        m.pages.rename(NodeKind.Page, "p1", " New title ")
        assertEquals("New title", m.state.value.tree!!.pages.first { it.id == "p1" }.title)
        assertNull(m.state.value.pages.dialog)
    }

    @Test
    fun deletingTheOpenPageClosesItAndSaysTrash() {
        val m = model()
        m.openPage("p1")
        m.pages.delete(NodeKind.Page, "p1")
        assertNull(m.state.value.pageId)
        assertEquals("Hello moved to the Trash", m.state.value.notice)
        assertTrue(m.state.value.tree!!.pages.none { it.id == "p1" })
    }

    @Test
    fun aDeleteSentAtOnceOffersUndoWhichRestoresIt() {
        backend.direct = true
        val m = model()
        m.pages.delete(NodeKind.Page, "p1")
        assertEquals("deleteNow:p1", backend.calls.last { it.startsWith("delete") })
        val s = m.state.value
        assertTrue(TreeRules.undoShown(s.notice, s.pages.deleteUndo))
        m.pages.undoDelete()
        assertTrue(backend.calls.last().startsWith("restore:") && backend.calls.last().endsWith(":p1"))
        assertEquals("Restored", m.state.value.notice)
        assertNull(m.state.value.pages.deleteUndo)
        assertTrue(m.state.value.tree!!.pages.any { it.id == "p1" })
    }

    @Test
    fun onlyANotebookAndAPageWithOpenTasksAskBeforeDeleting() {
        assertTrue(TreeRules.deleteAsks(NodeKind.Notebook, 0))
        assertFalse(TreeRules.deleteAsks(NodeKind.Section, 0))
        assertFalse(TreeRules.deleteAsks(NodeKind.Page, 0))
        assertTrue(TreeRules.deleteAsks(NodeKind.Page, 2))
    }

    @Test
    fun deleteInAPagesMenuDeletesAtOnce() {
        val m = model()
        m.pages.open(TreeDialog.Menu(NodeKind.Page, "p1"))
        m.pages.askDelete(NodeKind.Page, "p1")
        assertNull(m.state.value.pages.dialog)
        assertEquals("deletePage:p1", backend.calls.last { it.startsWith("delete") })
        assertEquals("Hello moved to the Trash", m.state.value.notice)
    }

    @Test
    fun deleteInANotebooksMenuAsksFirst() {
        val m = model()
        val nb = m.state.value.tree!!.notebooks.first().id
        m.pages.askDelete(NodeKind.Notebook, nb)
        assertEquals(TreeDialog.Delete(NodeKind.Notebook, nb), m.state.value.pages.dialog)
        assertTrue(m.state.value.tree!!.notebooks.any { it.id == nb })
    }

    @Test
    fun aQueuedDeleteOffersNoUndo() {
        val m = model()
        m.pages.delete(NodeKind.Page, "p1")
        assertEquals("deletePage:p1", backend.calls.last { it.startsWith("delete") })
        assertNull(m.state.value.pages.deleteUndo)
        assertFalse(TreeRules.undoShown(m.state.value.notice, m.state.value.pages.deleteUndo))
    }

    @Test
    fun undoGoesWithItsOwnToastOnly() {
        val undo = DeleteUndo("Hello moved to the Trash", com.notivelo.core.TrashKind.PAGE, "p1", "w1")
        assertTrue(TreeRules.undoShown("Hello moved to the Trash", undo))
        assertFalse(TreeRules.undoShown("Page moved", undo))
        assertFalse(TreeRules.undoShown(null, undo))
        assertEquals("Restored to Work / Plans", TreeRules.restored("Work / Plans"))
    }

    @Test
    fun keepingAPagesOpenTasksTellsTheBackendAndShowsTheGivenSentence() {
        val m = model()
        m.pages.delete(NodeKind.Page, "p1", "Moved to Trash 2 open tasks kept in your task list.")
        assertEquals("deletePage:p1:keepOpenTasks", backend.calls.last { it.startsWith("deletePage") })
        assertEquals("Moved to Trash 2 open tasks kept in your task list.", m.state.value.notice)
        assertTrue(m.state.value.tree!!.pages.none { it.id == "p1" })
    }

    @Test
    fun aPlainPageDeleteDoesNotKeepTheTasks() {
        val m = model()
        m.pages.delete(NodeKind.Page, "p1")
        assertEquals("deletePage:p1", backend.calls.last { it.startsWith("deletePage") })
    }

    @Test
    fun onlyOpenTopLevelTasksOfThePageAreCounted() {
        fun task(id: String, page: String?, done: Boolean = false, parent: String? = null) = com.notivelo.core.Task(
            id = id, workspaceId = "w1", title = id, description = "", done = done, priority = 4.toUByte(),
            dueDate = null, dueTime = null, assigneeId = null, pageId = page, parentId = parent, tagIds = emptyList(),
            checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
        )
        val tasks = listOf(task("a", "p1"), task("b", "p1"), task("c", "p1", done = true), task("d", "p1", parent = "a"), task("e", "p2"), task("f", null))
        assertEquals(2, TreeRules.openTasksOnPage(tasks, "p1"))
        assertEquals(0, TreeRules.openTasksOnPage(tasks, "p9"))
    }

    @Test
    fun theDeleteWordsAreTheWebs() {
        val w = DeletePageRules.Words(
            openTaskOne = "1 open task", openTasks = "%1\$s open tasks", taskOne = "1 task", tasks = "%1\$s tasks",
            moved = "Moved to Trash.", movedWith = "Moved to Trash %1\$s.", withTasks = "with its %1\$s", kept = "%1\$s kept in your task list",
        )
        assertEquals("1 open task", DeletePageRules.count(1, w.openTaskOne, w.openTasks))
        assertEquals("2 open tasks", DeletePageRules.count(2, w.openTaskOne, w.openTasks))
        assertEquals("Moved to Trash.", DeletePageRules.toast(0, 0, w))
        assertEquals("Moved to Trash with its 3 tasks.", DeletePageRules.toast(3, 0, w))
        assertEquals("Moved to Trash 2 open tasks kept in your task list.", DeletePageRules.toast(0, 2, w))
        assertEquals("Moved to Trash with its 1 task; 1 open task kept in your task list.", DeletePageRules.toast(1, 1, w))
    }

    @Test
    fun duplicatingAndMovingPages() {
        val m = model()
        m.pages.duplicate(NodeKind.Page, "p1")
        assertTrue(m.state.value.tree!!.pages.any { it.title == "Hello (copy)" })
        m.pages.movePage("p1", "s5")
        assertEquals("s5", m.state.value.tree!!.pages.first { it.id == "p1" }.sectionId)
        m.pages.moveSection("s5", "n1", "s1")
        assertEquals("s1", m.state.value.tree!!.sections.first { it.id == "s5" }.parentId)
    }

    @Test
    fun aRefusedWriteKeepsTheDialogOpenWithTheReason() {
        val m = model()
        m.pages.open(TreeDialog.Rename(NodeKind.Section, "s1"))
        backend.fail = BackendError.Other("Name is too long")
        m.pages.rename(NodeKind.Section, "s1", "x")
        assertEquals("Name is too long", m.state.value.pages.error)
        assertTrue(m.state.value.pages.dialog is TreeDialog.Rename)
        assertFalse(m.state.value.pages.busy)
    }

    @Test
    fun anOfflineWriteSaysSo() {
        val m = model()
        m.pages.open(TreeDialog.Delete(NodeKind.Page, "p1"))
        backend.fail = BackendError.Offline("offline")
        m.pages.delete(NodeKind.Page, "p1")
        assertEquals("Can't reach the server. Check your connection.", m.state.value.pages.error)
    }

    @Test
    fun theColourRowSetsTheSectionColour() {
        val m = model()
        m.pages.setColor(NodeKind.Section, "s1", TreeColors[1])
        assertEquals("sectionColor:s1:#0ea5e9", backend.calls.last())
        assertEquals("#0ea5e9", m.state.value.tree!!.sections.first { it.id == "s1" }.color)
        assertEquals(8, TreeColors.size)
    }

    @Test
    fun makingANotebookPrivateSaysHowManySharesEnded() {
        val m = model()
        m.pages.setNotebookVisibility("n1", "private")
        assertEquals("private", m.state.value.tree!!.notebooks.first { it.id == "n1" }.visibility)
        assertEquals("Notebook is now private to you; 2 page shares by others ended", m.state.value.notice)
        assertEquals("Notebook is now private to you; 1 page share by others ended", TreeRules.visibilityNotice(true, 1))
        assertEquals("Notebook is now private to you", TreeRules.visibilityNotice(true, 0))
        assertEquals("Notebook shared with the workspace", TreeRules.visibilityNotice(false, 0))
    }

    @Test
    fun favouritesAreOneListPerDeviceInOrder() {
        val text = Favourites.write(listOf("p2", "p1", "x"))
        assertEquals("p2,p1,x", text)
        assertEquals(listOf("p2", "p1", "x"), Favourites.parse(text))
        assertNull(Favourites.write(emptyList()))
        assertEquals(emptyList<String>(), Favourites.parse(null))
        // What older versions stored (one line per workspace) becomes the one list.
        assertEquals(listOf("p2", "p1", "x"), Favourites.parse("w1=p2,p1\nw2=x,p1\nw3="))
        assertEquals(listOf("a", "b"), Favourites.toggle(listOf("a"), "b"))
        assertEquals(listOf("a"), Favourites.toggle(listOf("a", "b"), "b"))
    }

    @Test
    fun recentLeavesOutFavouritesAndTheOpenPage() {
        val pages = (1..8).map { page("r$it", "s", updatedAt = "2026-11-2${it}T10:00:00Z") }
        val index = TreeIndex(Tree(emptyList(), listOf(section("s", "n")), pages))
        // The pages last opened, newest first (not the last edited): r8 is open, r7 a favourite, "gone" was deleted; five are left.
        val visited = listOf("r8", "r1", "r7", "gone", "r3", "r2", "r6", "r5", "r4")
        assertEquals(listOf("r1", "r3", "r2", "r6", "r5"), Favourites.recent(index, visited, listOf("r7"), "r8").map { it.id })
        assertEquals(listOf("r8", "r1", "r7", "r3", "r2"), Favourites.recent(index, visited, emptyList(), null).map { it.id })
        // A page never opened on this device is not in Recent, however lately it was edited.
        assertEquals(emptyList<String>(), Favourites.recent(index, emptyList(), emptyList(), null).map { it.id })
    }

    @Test
    fun anOpenedPageLeadsRecentAndEightAreKept() {
        assertEquals(listOf("b", "a"), Favourites.visit(listOf("a"), "b"))
        assertEquals(listOf("a", "b", "c"), Favourites.visit(listOf("b", "a", "c"), "a"))
        val same = listOf("a", "b")
        assertEquals(same, Favourites.visit(same, "a"))
        val full = (1..8).map { "p$it" }
        assertEquals(listOf("x") + full.take(7), Favourites.visit(full, "x"))
    }

    @Test
    fun openingAPagePutsItFirstInRecent() {
        val store = MemoryStore(refreshToken = "t")
        val m = AppViewModel(backend, store, dispatcher)
        m.openPage("p2")
        m.openPage("p1")
        assertEquals(listOf("p1", "p2"), m.state.value.recentPages.take(2))
        assertEquals(m.state.value.recentPages.joinToString(","), store.recentPages)
    }

    @Test
    fun aFavouriteGoesInAndOutAndDeadOnesAreSkipped() {
        val m = model()
        m.pages.toggleFavourite("p2")
        m.pages.toggleFavourite("p1")
        val ids = m.state.value.pages.favourites
        assertEquals(listOf("p2", "p1"), ids)
        assertEquals(listOf("p2", "p1"), Favourites.pages(TreeIndex(tree), ids).map { it.id })
        assertEquals(listOf("p1"), Favourites.pages(TreeIndex(tree), listOf("gone", "p1")).map { it.id })
        m.pages.toggleFavourite("p2")
        assertEquals(listOf("p1"), m.state.value.pages.favourites)
    }

    @Test
    fun favouritesOfEveryWorkspaceAreOneListOnTheDevice() {
        // What an older version stored: one line per workspace. All of them show, whichever workspace is open.
        val store = MemoryStore(refreshToken = "t").also { it.favourites = "w2=x\nw1=p1" }
        val m = AppViewModel(backend, store, dispatcher)
        assertEquals(listOf("x", "p1"), m.state.value.pages.favourites)
        m.pages.toggleFavourite("p2")
        assertEquals(listOf("x", "p1", "p2"), m.state.value.pages.favourites)
        assertEquals("x,p1,p2", store.favourites)
    }
}
