package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.core.DataExportFile
import com.notivelo.core.ImportedWorkspaceInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

class BackupBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var fail: BackendError? = null
    val imported = mutableListOf<Int>()

    override fun exportWorkspace(workspaceId: String): DataExportFile {
        fail?.let { throw it }
        return DataExportFile(bytes = byteArrayOf(1, 2, 3), filename = "First export.zip")
    }

    override fun importWorkspace(zip: ByteArray): ImportedWorkspaceInfo {
        fail?.let { throw it }
        imported += zip.size
        return ImportedWorkspaceInfo(workspaceId = "w9", name = "Imported")
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class WorkspaceBackupTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: BackupBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = BackupBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun exportingKeepsTheZipToShareUntilItIsCleared() {
        val m = model()
        m.account.exportWorkspaceData("w1")
        val a = m.state.value.account.workspace
        assertNull(a.data)
        assertEquals("First export.zip", a.exportFile?.name)
        m.account.clearWorkspaceExport()
        assertNull(m.state.value.account.workspace.exportFile)
    }

    @Test
    fun aRefusedExportSaysWhyAndFreesTheButtons() {
        backend.fail = BackendError.Other("Too many exports")
        val m = model()
        m.account.exportWorkspaceData("w1")
        assertNull(m.state.value.account.workspace.data)
        assertNull(m.state.value.account.workspace.exportFile)
        assertEquals("Too many exports", m.state.value.notice)
    }

    @Test
    fun importingSendsTheZipAndSaysWhatItMade() {
        val m = model()
        m.account.importWorkspaceData(ByteArray(7))
        assertEquals(listOf(7), backend.imported)
        assertNull(m.state.value.account.workspace.data)
        assertNotNull(m.state.value.notice)
        assertEquals("Imported as “Imported”", m.state.value.notice)
    }
}
