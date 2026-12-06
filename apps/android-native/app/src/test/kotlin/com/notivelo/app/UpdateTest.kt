package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.UpdateOffer
import com.notivelo.app.data.UpdateRules
import com.notivelo.app.data.UpdateSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** "A new version is available" (row 66): the feed rules, and the view model with a fake feed and a fake current version. */
@OptIn(ExperimentalCoroutinesApi::class)
class UpdateTest {
    private val dispatcher = UnconfinedTestDispatcher()

    @Before fun setUp() { Dispatchers.setMain(dispatcher) }
    @After fun tearDown() { Dispatchers.resetMain() }

    private fun feed(version: String, entry: String? = """{"url":"https://play.google.com/store/apps/details?id=com.notivelo.app.native"}""") =
        """{"version":"$version","platforms":{"windows-x86_64":{"url":"https://x"}${if (entry != null) ""","android-native":$entry""" else ""}}}"""

    @Test fun `versions compare number by number`() {
        assertTrue(UpdateRules.compare("1.10", "1.9") > 0)
        assertEquals(0, UpdateRules.compare("2", "2.0.0"))
        assertEquals(0, UpdateRules.compare("v1.2.3", "1.2.3-beta.1"))
        assertTrue(UpdateRules.compare("1.99.279", "1.99.280") < 0)
    }

    @Test fun `a newer android entry is offered`() {
        val o = UpdateRules.pick(feed("1.99.300"), "1.99.279")
        assertEquals(UpdateOffer("1.99.300", "https://play.google.com/store/apps/details?id=com.notivelo.app.native"), o)
    }

    @Test fun `nothing is offered for the same or older version, a missing entry, a plain http page or a broken feed`() {
        assertNull(UpdateRules.pick(feed("1.99.279"), "1.99.279"))
        assertNull(UpdateRules.pick(feed("1.0.0"), "1.99.279"))
        assertNull(UpdateRules.pick(feed("1.99.300", entry = null), "1.99.279"))
        assertNull(UpdateRules.pick(feed("1.99.300", """{"url":"http://example.test"}"""), "1.99.279"))
        assertNull(UpdateRules.pick("not json", "1.99.279"))
        assertNull(UpdateRules.pick(null, "1.99.279"))
    }

    @Test fun `development builds are never asked`() {
        assertTrue(UpdateRules.isDev("0.0.0"))
        assertFalse(UpdateRules.isDev("0.1.0"))
        assertNull(UpdateRules.pick(feed("1.99.300"), "0.0.0"))
    }

    private class Source(override val currentVersion: String, val json: String?) : UpdateSource {
        var reads = 0
        override fun feed(): String? { reads++; return json }
    }

    private fun model(source: Source, store: MemoryStore = MemoryStore(refreshToken = "t")) =
        AppViewModel(FakeBackend().apply { trees = mapOf("w1" to com.notivelo.core.Tree(emptyList(), emptyList(), emptyList())) }, store, dispatcher, updates = source)

    @Test fun `the toast shows for a newer version and closing remembers it`() {
        val store = MemoryStore(refreshToken = "t")
        val source = Source("1.99.279", feed("1.99.300"))
        val vm = model(source, store)
        assertEquals("1.99.300", vm.state.value.update?.version)
        assertEquals(1, source.reads)
        vm.dismissUpdate()
        assertNull(vm.state.value.update)
        assertEquals("1.99.300", store.dismissedUpdate)
        // The next launch does not offer the closed version again, but a newer one.
        assertNull(model(Source("1.99.279", feed("1.99.300")), store).state.value.update)
        assertNotNull(model(Source("1.99.279", feed("1.99.301")), store).state.value.update)
    }

    @Test fun `no feed says nothing`() {
        assertNull(model(Source("1.99.279", null)).state.value.update)
    }
}
