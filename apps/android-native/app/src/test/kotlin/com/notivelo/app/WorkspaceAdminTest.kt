package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.SettingsSection
import com.notivelo.app.ui.workspace.WorkspaceRules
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

class WsAdminBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val calls = mutableListOf<String>()
    var failWrite: BackendError? = null

    override fun createWorkspace(name: String): String {
        calls += "create:$name"
        failWrite?.let { throw it }
        base.workspaces = base.workspaces + workspace("w3", name)
        return "w3"
    }

    override fun renameWorkspace(workspaceId: String, name: String) {
        calls += "rename:$workspaceId:$name"
        failWrite?.let { throw it }
        base.workspaces = base.workspaces.map { if (it.id == workspaceId) workspace(it.id, name) else it }
    }

    override fun deleteWorkspace(workspaceId: String) {
        calls += "delete:$workspaceId"
        failWrite?.let { throw it }
        base.workspaces = base.workspaces.filter { it.id != workspaceId }
    }

    override fun leaveWorkspace(workspaceId: String) {
        calls += "leave:$workspaceId"
        failWrite?.let { throw it }
        base.workspaces = base.workspaces.filter { it.id != workspaceId }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class WorkspaceAdminTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: WsAdminBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = WsAdminBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun rolesDecideWhoRenamesAndDeletes() {
        assertTrue(WorkspaceRules.canRename("owner"))
        assertTrue(WorkspaceRules.canRename("admin"))
        assertFalse(WorkspaceRules.canRename("member"))
        assertTrue(WorkspaceRules.canDelete("owner"))
        assertFalse(WorkspaceRules.canDelete("admin"))
        assertFalse(WorkspaceRules.canDelete(null))
    }

    @Test
    fun namesAreOneToAHundredCharacters() {
        assertFalse(WorkspaceRules.nameOk("   "))
        assertTrue(WorkspaceRules.nameOk(" A "))
        assertTrue(WorkspaceRules.nameOk("x".repeat(100)))
        assertFalse(WorkspaceRules.nameOk("x".repeat(101)))
        assertFalse(WorkspaceRules.renameChanges("First", "First"))
        assertFalse(WorkspaceRules.renameChanges("First", " First "))
        assertTrue(WorkspaceRules.renameChanges("First", "Firsty"))
        assertTrue(WorkspaceRules.confirmsDelete("First", "First"))
        assertFalse(WorkspaceRules.confirmsDelete("first", "First"))
    }

    @Test
    fun theWorkspaceSettingsOpenOnTheWorkspaceScope() {
        val m = model()
        m.account.openWorkspaceSettings(SettingsSection.General)
        val s = m.state.value.settings
        assertEquals(SettingsSection.General, s?.section)
        assertTrue(s?.workspace == true)
        assertEquals(SettingsSection.General, SettingsSection.of(true).first())
        assertTrue(SettingsSection.of(true).all { it.group == "Workspace" })
        assertTrue(SettingsSection.Profile in SettingsSection.of(false))
        assertFalse(SettingsSection.General in SettingsSection.of(false))
    }

    @Test
    fun creatingOpensTheNewWorkspace() {
        val m = model()
        m.account.newWorkspaceDialog(true)
        assertTrue(m.state.value.account.workspace.creating)
        m.account.createWorkspace("  Third  ")
        assertEquals(listOf("create:Third"), backend.calls)
        assertEquals("w3", m.state.value.workspaceId)
        assertEquals(3, m.state.value.workspaces.size)
        assertFalse(m.state.value.account.workspace.creating)
        assertEquals("Created “Third”", m.state.value.notice)
    }

    @Test
    fun aBlankNameIsNeverSent() {
        val m = model()
        m.account.createWorkspace("   ")
        m.account.renameWorkspace("w1", "")
        assertTrue(backend.calls.isEmpty())
    }

    @Test
    fun aRefusedCreateKeepsTheDialogWithTheMessage() {
        backend.failWrite = BackendError.Other("Name too long")
        val m = model()
        m.account.newWorkspaceDialog(true)
        m.account.createWorkspace("Third")
        val w = m.state.value.account.workspace
        assertTrue(w.creating)
        assertEquals("Name too long", w.error)
        assertFalse(w.busy)
        assertEquals(0, w.done)
    }

    @Test
    fun renamingReadsTheListAgain() {
        val m = model()
        m.account.renameWorkspace("w1", "Renamed")
        assertEquals("Renamed", m.state.value.workspaces.first { it.id == "w1" }.name)
        assertEquals("Workspace renamed", m.state.value.notice)
        assertEquals(1, m.state.value.account.workspace.done)
    }

    @Test
    fun deletingTheCurrentWorkspaceClosesItsPageAndMovesOn() {
        val m = model()
        assertEquals("w1", m.state.value.workspaceId)
        m.account.openWorkspaceSettings(SettingsSection.General)
        m.account.deleteWorkspace("w1")
        assertEquals(listOf("delete:w1"), backend.calls)
        assertNull(m.state.value.pageId)
        assertNull(m.state.value.settings)
        assertEquals("w2", m.state.value.workspaceId)
        assertEquals(listOf("w2"), m.state.value.workspaces.map { it.id })
        assertEquals("Workspace deleted", m.state.value.notice)
    }

    @Test
    fun leavingSaysWhichWorkspace() {
        val m = model()
        m.account.leaveWorkspace("w1")
        assertEquals("You left “First”", m.state.value.notice)
        assertEquals("w2", m.state.value.workspaceId)
    }
}
