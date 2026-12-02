package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.settings.FeedbackRules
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

class FeedbackBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val sent = mutableListOf<List<String?>>()
    var failure: BackendError? = null

    override fun sendFeedback(message: String, page: String?, clientVersion: String, platform: String): Boolean {
        failure?.let { throw it }
        sent += listOf(message, page, clientVersion, platform)
        return true
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class FeedbackTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FeedbackBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FeedbackBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun theMessageIsOneToFourThousandCharacters() {
        assertFalse(FeedbackRules.canSend(""))
        assertFalse(FeedbackRules.canSend("   \n"))
        assertTrue(FeedbackRules.canSend("a"))
        assertTrue(FeedbackRules.canSend("a".repeat(4000)))
        assertFalse(FeedbackRules.canSend("a".repeat(4001)))
        assertEquals("/w/w1", FeedbackRules.page("w1"))
        assertNull(FeedbackRules.page(null))
    }

    @Test
    fun aSentMessageGoesWithTheVersionAndWhereYouAreThenClears() {
        val m = model()
        m.account.openFeedback()
        m.account.setFeedbackDraft("  Love it  ")
        m.account.sendFeedback("1.99.7")
        assertEquals(listOf(listOf<String?>("Love it", "/w/w1", "1.99.7", "android")), backend.sent)
        val f = m.state.value.account.feedback
        assertFalse(f.open)
        assertEquals("", f.draft)
        assertEquals("Thanks, your feedback was sent.", m.state.value.notice)
    }

    @Test
    fun aFailedSendKeepsTheDraftAndTheDialog() {
        backend.failure = BackendError.Other("Too many requests")
        val m = model()
        m.account.openFeedback()
        m.account.setFeedbackDraft("Something")
        m.account.sendFeedback("1.0")
        val f = m.state.value.account.feedback
        assertTrue(f.open)
        assertEquals("Something", f.draft)
        assertFalse(f.busy)
        assertEquals("Too many requests", m.state.value.notice)
    }

    @Test
    fun closingKeepsTheDraft() {
        val m = model()
        m.account.openFeedback()
        m.account.setFeedbackDraft("half a thought")
        m.account.closeFeedback()
        assertFalse(m.state.value.account.feedback.open)
        assertEquals("half a thought", m.state.value.account.feedback.draft)
    }

    @Test
    fun anEmptyDraftIsNeverSent() {
        val m = model()
        m.account.setFeedbackDraft("   ")
        m.account.sendFeedback("1.0")
        assertTrue(backend.sent.isEmpty())
    }
}
