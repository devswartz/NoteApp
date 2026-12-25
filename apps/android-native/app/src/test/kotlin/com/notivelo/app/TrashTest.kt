package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.workspace.TrashRules
import com.notivelo.core.TrashEntry
import com.notivelo.core.TrashKind
import com.notivelo.core.TrashedTask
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
import java.time.Instant

fun trashed(
    kind: TrashKind,
    id: String,
    name: String,
    path: String = "Work > Notes",
    by: String? = "Ann",
    deletedAt: String = "2026-11-28T10:00:00Z",
    left: UInt = 57u,
    pages: UInt = 0u,
    sections: UInt = 0u,
) = TrashEntry(kind, id, name, null, deletedAt, "u1", by, "2027-01-27T10:00:00Z", left, path, pages, sections)

fun trashedTask(
    id: String,
    title: String,
    path: String = "Work > Notes > Plan",
    by: String? = "Ann",
    deletedAt: String = "2026-11-28T10:00:00Z",
    left: UInt = 57u,
    subtasks: UInt = 0u,
) = TrashedTask(id, title, deletedAt, "u1", by, "2027-01-27T10:00:00Z", left, path, subtasks)

class TrashBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var entries = mutableListOf(
        trashed(TrashKind.PAGE, "p1", "Old plan"),
        trashed(TrashKind.SECTION, "s1", "Drafts", pages = 3u, sections = 1u),
        trashed(TrashKind.NOTEBOOK, "n1", "", path = "", by = null, left = 1u, pages = 1u, sections = 2u),
    )
    var tasks = mutableListOf(trashedTask("t1", "Call Ann", deletedAt = "2026-11-29T10:00:00Z", subtasks = 2u))
    /** What `restoreTask` answers: false when the task can't come back. */
    var taskComesBack = true
    var movedTo: String? = null
    var failRestore: BackendError? = null
    var readFails = false
    val calls = mutableListOf<String>()

    override fun trash(workspaceId: String): List<TrashEntry> = entries.toList()

    override fun trashedTasks(workspaceId: String): List<TrashedTask> = tasks.toList()

    override fun restoreTask(taskId: String): Boolean {
        calls += "restoreTask:$taskId"
        failRestore?.let { throw it }
        if (taskComesBack) tasks.removeAll { it.id == taskId }
        return taskComesBack
    }

    override fun deleteTaskForever(taskId: String) {
        calls += "foreverTask:$taskId"
        tasks.removeAll { it.id == taskId }
    }

    override fun restoreFromTrash(workspaceId: String, kind: TrashKind, id: String): String? {
        calls += "restore:$kind:$id"
        failRestore?.let { throw it }
        entries.removeAll { it.id == id }
        return movedTo
    }

    override fun trashedPage(pageId: String): com.notivelo.core.PageInfo {
        calls += "read:$pageId"
        if (readFails) throw BackendError.Other("This page can’t be read.")
        return com.notivelo.app.look.LookPage(emptyList(), emptyList()).info()
    }

    override fun deleteForever(workspaceId: String, kind: TrashKind, id: String) {
        calls += "forever:$kind:$id"
        entries.removeAll { it.id == id }
    }

    override fun emptyTrash(workspaceId: String): Int {
        calls += "empty"
        val n = entries.size + tasks.size
        entries.clear()
        tasks.clear()
        return n
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class TrashTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: TrashBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = TrashBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    private val now = Instant.parse("2026-12-01T10:00:00Z")

    @Test
    fun theLineUnderANameSaysWhereWhatWhoAndHowLong() {
        assertEquals("from Work > Notes · deleted 3 days ago by Ann · removed in 57 days", TrashRules.describe(trashed(TrashKind.PAGE, "p", "x"), now))
        assertEquals(
            "from Work > Notes · 1 subsection, 3 pages · deleted 3 days ago by Ann · removed in 57 days",
            TrashRules.describe(trashed(TrashKind.SECTION, "s", "x", pages = 3u, sections = 1u), now),
        )
        assertEquals(
            "2 subsections, 1 page · deleted today · removed in 1 day",
            TrashRules.describe(trashed(TrashKind.NOTEBOOK, "n", "x", path = "", by = null, left = 1u, pages = 1u, sections = 2u, deletedAt = "2026-12-01T09:00:00Z"), now),
        )
        assertEquals("Untitled", TrashRules.title(trashed(TrashKind.PAGE, "p", " ")))
    }

    @Test
    fun onlyOwnersAndAdminsEmpty() {
        assertTrue(TrashRules.canEmpty("owner"))
        assertTrue(TrashRules.canEmpty("admin"))
        assertFalse(TrashRules.canEmpty("member"))
        assertEquals("Restored", TrashRules.restoredToast(null))
        assertEquals("Restored", TrashRules.restoredToast(""))
        assertEquals("Restored to Inbox", TrashRules.restoredToast("Inbox"))
        assertEquals("Deleted 1 item forever", TrashRules.emptiedToast(1))
        assertEquals("Deleted 3 items forever", TrashRules.emptiedToast(3))
    }

    @Test
    fun theTrashLoadsForTheOpenWorkspace() {
        val m = model()
        m.account.loadTrash()
        val t = m.state.value.account.trash
        assertTrue(t.loaded)
        assertEquals("w1", t.workspaceId)
        assertEquals(3, t.entries.size)
    }

    @Test
    fun restoringPutsItBackAndReloadsTheList() {
        backend.movedTo = "Inbox"
        val m = model()
        m.account.loadTrash()
        m.account.restoreFromTrash(m.state.value.account.trash.entries.first())
        assertEquals(listOf("restore:PAGE:p1"), backend.calls)
        assertEquals(2, m.state.value.account.trash.entries.size)
        assertNull(m.state.value.account.trash.busy)
        assertEquals("Restored to Inbox", m.state.value.notice)
    }

    @Test
    fun aRefusedRestoreSaysWhy() {
        backend.failRestore = BackendError.Other("Restore the notebook first")
        val m = model()
        m.account.loadTrash()
        m.account.restoreFromTrash(m.state.value.account.trash.entries[1])
        assertEquals(3, m.state.value.account.trash.entries.size)
        assertNull(m.state.value.account.trash.busy)
        assertEquals("Restore the notebook first", m.state.value.notice)
    }

    @Test
    fun deleteForeverAndEmpty() {
        val m = model()
        m.account.loadTrash()
        m.account.deleteForever(m.state.value.account.trash.entries.first())
        assertEquals(2, m.state.value.account.trash.entries.size)
        m.account.emptyTrash()
        assertEquals(0, m.state.value.account.trash.entries.size)
        assertEquals(0, m.state.value.account.trash.tasks.size)
        assertEquals("Deleted 3 items forever", m.state.value.notice)
        assertEquals(listOf("forever:PAGE:p1", "empty"), backend.calls)
    }

    @Test
    fun deletedTasksAreListedWithThePagesNewestFirst() {
        val m = model()
        m.account.loadTrash()
        val t = m.state.value.account.trash
        assertEquals(listOf("t1"), t.tasks.map { it.id })
        // The task was deleted a day after the rest.
        assertEquals(listOf("TASK:t1", "PAGE:p1", "SECTION:s1", "NOTEBOOK:n1"), TrashRules.rows(t.entries, t.tasks).map(TrashRules::key))
    }

    @Test
    fun aTasksLineSaysWhereItWasAndWhatWentWithIt() {
        assertEquals(
            "from Work > Notes > Plan · 2 subtasks · deleted 3 days ago by Ann · removed in 57 days",
            TrashRules.describe(trashedTask("t", "x", subtasks = 2u), "2 subtasks", now),
        )
        assertEquals(
            "deleted today · removed in 1 day",
            TrashRules.describe(trashedTask("t", "x", path = "", by = null, left = 1u, deletedAt = "2026-12-01T09:00:00Z"), null, now),
        )
    }

    @Test
    fun aTrashWithOnlyTasksIsNotEmpty() {
        backend.entries.clear()
        val m = model()
        m.account.loadTrash()
        val t = m.state.value.account.trash
        assertEquals(1, TrashRules.rows(t.entries, t.tasks).size)
    }

    @Test
    fun restoringATaskBringsItBackAndReloadsTheList() {
        val m = model()
        m.account.loadTrash()
        m.account.restoreTaskFromTrash(m.state.value.account.trash.tasks.first())
        assertEquals(listOf("restoreTask:t1"), backend.calls)
        assertEquals(0, m.state.value.account.trash.tasks.size)
        assertEquals(3, m.state.value.account.trash.entries.size)
        assertNull(m.state.value.account.trash.busy)
        assertEquals("Restored", m.state.value.notice)
    }

    @Test
    fun aTaskThatCannotComeBackStaysAndSaysSo() {
        backend.taskComesBack = false
        val m = model()
        m.account.loadTrash()
        m.account.restoreTaskFromTrash(m.state.value.account.trash.tasks.first())
        assertEquals(1, m.state.value.account.trash.tasks.size)
        assertNull(m.state.value.account.trash.busy)
        assertEquals("Could not restore it.", m.state.value.notice)
    }

    @Test
    fun aRefusedTaskRestoreSaysWhy() {
        backend.failRestore = BackendError.Other("You can only view this workspace.")
        val m = model()
        m.account.loadTrash()
        m.account.restoreTaskFromTrash(m.state.value.account.trash.tasks.first())
        assertEquals(1, m.state.value.account.trash.tasks.size)
        assertNull(m.state.value.account.trash.busy)
        assertEquals("You can only view this workspace.", m.state.value.notice)
    }

    @Test
    fun aTaskIsDeletedForever() {
        val m = model()
        m.account.loadTrash()
        m.account.deleteTaskForever(m.state.value.account.trash.tasks.first())
        assertEquals(listOf("foreverTask:t1"), backend.calls)
        assertEquals(0, m.state.value.account.trash.tasks.size)
        assertEquals(3, m.state.value.account.trash.entries.size)
    }

    private fun inTrash(): AppViewModel {
        val m = model()
        m.account.openWorkspaceSettings(com.notivelo.app.data.SettingsSection.Trash)
        return m
    }

    @Test
    fun aTrashedPageOpensReadOnlyAndBackLeadsToTheList() {
        val m = inTrash()
        m.account.openTrashedPage("p1", "Old plan")
        val t = m.state.value.settings?.trashedPage
        assertEquals("p1", t?.id)
        assertEquals("Old plan", t?.title)
        assertTrue(t?.info != null)
        assertEquals(listOf("read:p1"), backend.calls)
        m.settingsBack()
        assertNull(m.state.value.settings?.trashedPage)
        assertEquals(com.notivelo.app.data.SettingsSection.Trash, m.state.value.settings?.section)
    }

    @Test
    fun aPageThatCannotBeReadSaysSo() {
        backend.readFails = true
        val m = inTrash()
        m.account.openTrashedPage("p1", " ")
        val t = m.state.value.settings?.trashedPage
        assertEquals("Untitled", t?.title)
        assertNull(t?.info)
        assertEquals("This page can’t be read.", t?.failed)
    }

    @Test
    fun restoringATrashedPageOpensItEditable() {
        backend.movedTo = "Inbox"
        val m = inTrash()
        m.account.openTrashedPage("p1", "Old plan")
        m.account.restoreTrashedPage()
        assertTrue(backend.calls.contains("restore:PAGE:p1"))
        val s = m.state.value
        assertNull(s.settings)
        // The page is chosen at once; the tree read after it keeps the choice when the server tree has the page (the fake has not).
        assertEquals(com.notivelo.app.data.Tab.Notes, s.tab)
        assertEquals("Restored to Inbox", s.notice)
    }

    @Test
    fun aRefusedRestoreKeepsThePageOpen() {
        backend.failRestore = BackendError.Other("Its notebook is in the Trash too.")
        val m = inTrash()
        m.account.openTrashedPage("p1", "Old plan")
        m.account.restoreTrashedPage()
        val s = m.state.value
        assertEquals(false, s.settings?.trashedPage?.restoring)
        assertEquals("Its notebook is in the Trash too.", s.notice)
        assertNull(s.pageId)
    }

    @Test
    fun viewersGetNoRestoreButton() {
        assertTrue(com.notivelo.app.ui.page.canRestoreTrashed("member"))
        assertFalse(com.notivelo.app.ui.page.canRestoreTrashed("viewer"))
    }
}
