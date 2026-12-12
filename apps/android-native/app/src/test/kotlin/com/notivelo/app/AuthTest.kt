package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.app.ui.auth.forgotUrl
import com.notivelo.app.ui.auth.registerError
import com.notivelo.app.ui.auth.resendLabel
import com.notivelo.app.ui.auth.webUrl
import com.notivelo.core.SignedIn
import com.notivelo.core.User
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

/** The fake with the sign-up calls; the new account starts unconfirmed. */
class SignUpBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val newUser = User(id = "u2", email = "new@example.com", name = "New Person", color = "#6366f1", emailVerified = false)
    var confirmed = false
    var alreadyConfirmed = false
    var registerFailure: BackendError? = null
    var resendFailure: BackendError? = null
    val sent = mutableListOf<String>()

    override fun register(server: String, name: String, email: String, password: String): SignedIn {
        sent += "register:$server:$name:$email"
        registerFailure?.let { throw it }
        return SignedIn(user = newUser, refreshToken = "rt-new")
    }

    override fun resendVerification(): Boolean {
        sent += "resend"
        resendFailure?.let { throw it }
        return alreadyConfirmed
    }

    override fun profile(): User = if (confirmed) newUser.copy(emailVerified = true) else newUser
}

@OptIn(ExperimentalCoroutinesApi::class)
class AuthTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: SignUpBackend
    private lateinit var store: MemoryStore

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = SignUpBackend()
        store = MemoryStore()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, store, dispatcher)

    @Test
    fun registerFormRulesMatchTheWeb() {
        assertNotNull(registerError("", "a@b.co", "longenough"))
        assertNotNull(registerError("Ann", "not-an-address", "longenough"))
        assertNotNull(registerError("Ann", "a@b.co", "short"))
        assertNotNull(registerError("Ann", "a@b.co", "x".repeat(73)))
        assertNull(registerError("Ann", " a@b.co ", "x".repeat(72)))
    }

    @Test
    fun webAddressesFollowTheServer() {
        assertEquals("https://s.test/terms", webUrl("https://s.test/", "/terms"))
        assertEquals("https://s.test/login?mode=forgot", forgotUrl("https://s.test", "nope"))
        assertEquals("https://s.test/login?mode=forgot&email=a%40b.co", forgotUrl("https://s.test/", " a@b.co "))
        assertEquals("Resend email", resendLabel(0))
        assertEquals("Resend email (42s)", resendLabel(42))
    }

    @Test
    fun aBadFormIsRefusedBeforeTheServerIsAsked() {
        val m = model()
        m.auth.register("https://s.test", "Ann", "bad", "longenough")
        assertEquals("Enter a valid email address.", m.state.value.error)
        assertTrue(backend.sent.isEmpty())
    }

    @Test
    fun registeringSignsInAndAnUnconfirmedAddressWaitsOnCheckYourEmail() {
        val m = model()
        m.auth.register("https://s.test/", " New Person ", " new@example.com ", "longenough")
        assertEquals(listOf("register:https://s.test/:New Person:new@example.com"), backend.sent)
        assertEquals(Phase.SignedIn, m.state.value.phase)
        assertEquals(false, m.state.value.user?.emailVerified)
        assertFalse(m.state.value.signingIn)
    }

    @Test
    fun aRefusedSignUpShowsTheServersWords() {
        backend.registerFailure = BackendError.Other("Sign-up is closed.")
        val m = model()
        m.auth.register("https://s.test", "Ann", "ann@example.com", "longenough")
        assertEquals("Sign-up is closed.", m.state.value.error)
        assertEquals(Phase.SignedOut, m.state.value.phase)
        assertFalse(m.state.value.signingIn)
        backend.registerFailure = BackendError.Offline("x")
        m.auth.register("https://s.test", "Ann", "ann@example.com", "longenough")
        assertEquals("Can't reach the server. Check your connection.", m.state.value.error)
        m.auth.clearError()
        assertNull(m.state.value.error)
    }

    @Test
    fun resendStartsTheCountdownAndIsHeldUntilItEnds() {
        val m = model()
        m.auth.register("https://s.test", "New Person", "new@example.com", "longenough")
        backend.sent.clear()
        m.auth.resendVerification()
        assertEquals(listOf("resend"), backend.sent)
        assertEquals(60, m.state.value.auth.cooldown)
        assertEquals("We sent a new link to new@example.com. Older links no longer work.", m.state.value.auth.info)
        m.auth.resendVerification()
        assertEquals(listOf("resend"), backend.sent)
        dispatcher.scheduler.advanceTimeBy(61_000)
        assertEquals(0, m.state.value.auth.cooldown)
    }

    @Test
    fun aRefusedResendKeepsTheCountdownAndSaysWhy() {
        val m = model()
        m.auth.register("https://s.test", "New Person", "new@example.com", "longenough")
        backend.resendFailure = BackendError.Other("Try again in a minute.")
        m.auth.resendVerification()
        assertEquals("Try again in a minute.", m.state.value.auth.error)
        assertEquals(60, m.state.value.auth.cooldown)
    }

    @Test
    fun verifiedContinuesIntoTheApp() {
        val m = model()
        m.auth.register("https://s.test", "New Person", "new@example.com", "longenough")
        m.auth.recheckVerified()
        assertEquals("Not confirmed yet. Open the link in the email we sent, then try again.", m.state.value.auth.info)
        assertEquals(false, m.state.value.user?.emailVerified)
        backend.confirmed = true
        m.auth.recheckVerified()
        assertEquals(true, m.state.value.user?.emailVerified)
        assertNull(m.state.value.auth.info)
        assertFalse(m.state.value.auth.checking)
        assertTrue(m.state.value.workspaces.isNotEmpty())
    }

    @Test
    fun resendOnAnAlreadyConfirmedAddressContinuesToo() {
        val m = model()
        m.auth.register("https://s.test", "New Person", "new@example.com", "longenough")
        backend.confirmed = true
        backend.alreadyConfirmed = true
        m.auth.resendVerification()
        assertEquals(true, m.state.value.user?.emailVerified)
        assertEquals(0, m.state.value.auth.cooldown)
    }
}
