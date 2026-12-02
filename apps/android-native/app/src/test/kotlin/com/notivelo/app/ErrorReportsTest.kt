package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.auth.ErrorReports
import com.notivelo.app.ui.auth.userAgentFor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ReportBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val reported = mutableListOf<String>()
    var failWith: BackendError? = null

    override fun reportClientError(message: String, stack: String?, source: String?, version: String?, userAgent: String?) {
        failWith?.let { throw it }
        reported += "$message|$source|$version|$userAgent|${stack.orEmpty().isNotEmpty()}"
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ErrorReportsTest {
    @get:Rule
    val tmp = TemporaryFolder()
    private val dispatcher = UnconfinedTestDispatcher()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    @Test
    fun aCrashIsKeptAndReadBack() {
        val r = ErrorReports(tmp.newFolder("c"), "0.1.0", 34)
        r.record(IllegalStateException("bad\nthing"), "main", now = 1)
        val p = r.pending().single()
        assertEquals("java.lang.IllegalStateException: bad thing", p.message)
        assertEquals("main", p.source)
        assertTrue(p.stack.contains("IllegalStateException"))
        r.clear(p.id)
        assertTrue(r.pending().isEmpty())
    }

    @Test
    fun onlyTheNewestFiveAreKept() {
        val r = ErrorReports(tmp.newFolder("c"), "0.1.0", 34)
        for (i in 1..8) r.record(RuntimeException("e$i"), null, now = i.toLong() + 100)
        assertEquals(listOf("e4", "e5", "e6", "e7", "e8"), r.pending().map { it.message.substringAfter(": ") })
        assertEquals(null, r.pending().first().source)
    }

    @Test
    fun keptCrashesGoToTheServerOnSignInAndAreDeleted() {
        val r = ErrorReports(tmp.newFolder("c"), "0.1.0", 34)
        r.record(RuntimeException("boom"), "main", now = 1)
        val backend = ReportBackend()
        val m = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)
        m.auth.flushReports(r)
        assertEquals(listOf("java.lang.RuntimeException: boom|main|0.1.0|" + userAgentFor("0.1.0", 34) + "|true"), backend.reported)
        assertTrue(r.pending().isEmpty())
    }

    @Test
    fun aFailedSendKeepsTheCrashForNextTime() {
        val r = ErrorReports(tmp.newFolder("c"), "0.1.0", 34)
        r.record(RuntimeException("boom"), null, now = 1)
        val backend = ReportBackend().also { it.failWith = BackendError.Offline("x") }
        val m = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)
        m.auth.flushReports(r)
        assertEquals(1, r.pending().size)
    }
}
