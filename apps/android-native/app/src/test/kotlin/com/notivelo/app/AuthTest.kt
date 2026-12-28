package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.PendingInvite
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

    // Invites and the 6-digit code.
    var registerConfirms = false
    var codeFailure: BackendError? = null
    var inviteFailure: BackendError? = null
    var lookupFailure: BackendError? = null
    var info = com.notivelo.core.InviteInfo("w2", "Second", "Sam", "new@example.com", "member", false, null)

    override fun registerInvited(server: String, name: String, email: String, password: String, token: String, proof: String?): SignedIn {
        sent += "registerInvited:$email:$token:${proof ?: "-"}"
        registerFailure?.let { throw it }
        if (registerConfirms) confirmed = true
        return SignedIn(user = if (registerConfirms) newUser.copy(emailVerified = true) else newUser, refreshToken = "rt-new")
    }

    override fun verifyEmailCode(code: String) {
        sent += "code:$code"
        codeFailure?.let { throw it }
        confirmed = true
    }

    override fun verifyInvite(token: String, proof: String): String? {
        sent += "verifyInvite:$token:$proof"
        inviteFailure?.let { throw it }
        confirmed = true
        return info.workspaceId
    }

    override fun inviteInfo(token: String): com.notivelo.core.InviteInfo {
        sent += "inviteInfo:$token"
        lookupFailure?.let { throw it }
        return info
    }

    override fun inviteInfoAt(server: String, token: String) = inviteInfo(token)

    // Accounts at the core ("Create account" on the first screen).
    var coreInfo = com.notivelo.app.data.CoreSignInInfo()
    override fun coreSignInInfo(server: String) = coreInfo
    override fun beginCoreSignIn(server: String, redirectUri: String): String { sent += "core-sign-in"; return "https://id.test/auth?in" }
    override fun beginCoreSignUp(server: String, redirectUri: String): String { sent += "core-sign-up"; return "https://id.test/auth?up" }
    var coreFinish: BackendError? = null
    override fun finishCoreSignIn(server: String, callbackUrl: String): SignedIn =
        coreFinish?.let { throw it } ?: SignedIn(user = newUser.copy(emailVerified = true), refreshToken = "rt-core")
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
        assertEquals("We sent a new code and link to new@example.com. Older ones no longer work.", m.state.value.auth.info)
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

    private val proof = "0123456789abcdef0123456789abcdef"

    @Test
    fun inviteLinksAreReadWithTheirProof() {
        val i = PendingInvite.fromLink("https://app.notiveloapp.com/invite/tok%2D1#e=$proof")!!
        assertEquals(PendingInvite("tok-1", proof), i)
        assertEquals(PendingInvite("abc"), PendingInvite.fromLink("notivelo://invite/abc"))
        assertNull(PendingInvite.fromLink("https://app.notiveloapp.com/invite/abc#e=nothex")!!.proof)
        assertNull(PendingInvite.fromLink("https://app.notiveloapp.com/w/abc"))
        assertNull(PendingInvite.fromLink("https://app.notiveloapp.com/invite/"))
        val kept = PendingInvite("t", proof, "w2", "a@b.co")
        assertEquals(kept, PendingInvite.decode(kept.encode()))
        assertEquals(PendingInvite("t"), PendingInvite.decode(PendingInvite("t").encode()))
    }

    @Test
    fun theCodeConfirmsAndAWrongOneStaysToBeFixed() {
        val m = model()
        m.auth.register("https://s.test", "New Person", "new@example.com", "longenough")
        m.auth.setCode("12a 34-5678")
        assertEquals("123456", m.state.value.auth.code)
        backend.codeFailure = BackendError.Other("That code is not right.", 400, "code_wrong")
        m.auth.confirmCode()
        assertEquals("That code is not right.", m.state.value.auth.error)
        assertEquals("123456", m.state.value.auth.code)
        backend.codeFailure = BackendError.Other("This code has expired.", 400, "code_expired")
        m.auth.confirmCode()
        assertEquals("", m.state.value.auth.code)
        backend.codeFailure = null
        m.auth.setCode("654321")
        m.auth.confirmCode()
        assertTrue(backend.sent.contains("code:654321"))
        assertEquals(true, m.state.value.user?.emailVerified)
    }

    @Test
    fun anInviteLinkSurvivesSignUpAndOpensItsWorkspace() {
        val m = model()
        assertTrue(m.takeInvite("https://app.notiveloapp.com/invite/tok#e=$proof"))
        // Kept on the device, with the workspace and address from the lookup (the sign-up form fills it in).
        assertEquals(PendingInvite("tok", proof, "w2", "new@example.com"), PendingInvite.decode(store.pendingInvite))
        assertEquals("new@example.com", m.state.value.invite?.email)
        // A restart reads it back.
        assertEquals("new@example.com", model().state.value.invite?.email)
        backend.registerConfirms = true
        m.auth.register("https://s.test", "New Person", "new@example.com", "longenough")
        assertTrue(backend.sent.contains("registerInvited:new@example.com:tok:$proof"))
        assertEquals(true, m.state.value.user?.emailVerified)
        assertEquals("w2", m.state.value.workspaceId)
        assertNull(m.state.value.invite)
        assertNull(store.pendingInvite)
        assertNull(m.state.value.extras.join)
    }

    @Test
    fun signedInButUnconfirmedTheInviteProofConfirmsAndJoins() {
        val m = model()
        m.auth.register("https://s.test", "New Person", "new@example.com", "longenough")
        assertEquals(false, m.state.value.user?.emailVerified)
        m.takeInvite("https://app.notiveloapp.com/invite/tok#e=$proof")
        assertTrue(backend.sent.contains("verifyInvite:tok:$proof"))
        assertEquals(true, m.state.value.user?.emailVerified)
        assertEquals("w2", m.state.value.workspaceId)
        assertNull(store.pendingInvite)
    }

    @Test
    fun aRefusedProofLeavesTheCodeAndAUsedInviteCountsAsJoined() {
        val m = model()
        m.auth.register("https://s.test", "New Person", "new@example.com", "longenough")
        backend.inviteFailure = BackendError.Other("This invite link can't confirm your email.", 400)
        backend.info = backend.info.copy(workspaceId = "gone")
        m.takeInvite("https://app.notiveloapp.com/invite/tok#e=$proof")
        assertEquals(false, m.state.value.user?.emailVerified)
        assertEquals(PendingInvite("tok", null, "gone", "new@example.com"), m.state.value.invite)
        assertFalse(m.state.value.auth.joining)
        // Confirmed by code; the invite was used meanwhile (404): no Join dialog.
        backend.lookupFailure = BackendError.Other("This invite link is no longer valid", 404)
        m.auth.setCode("123456")
        m.auth.confirmCode()
        assertEquals(true, m.state.value.user?.emailVerified)
        assertNull(m.state.value.invite)
        assertNull(m.state.value.extras.join)
    }

    @Test
    fun createAccountAtTheCoreFollowsTheServerAndOpensItsSignUp() {
        val m = model()
        // Until the server answers (and on a server with passwords): the password form, no core button.
        assertEquals(true, m.state.value.auth.passwords)
        assertEquals(com.notivelo.app.data.CoreSignUp.OFF, m.state.value.auth.coreSignUp)
        backend.coreInfo = com.notivelo.app.data.CoreSignInInfo("Notivelo account", passwords = false, signUp = com.notivelo.app.data.CoreSignUp.DIRECT)
        m.auth.loadCoreSignIn("https://s.test")
        assertEquals("Notivelo account", m.state.value.auth.coreName)
        assertEquals(false, m.state.value.auth.passwords)
        assertEquals(com.notivelo.app.data.CoreSignUp.DIRECT, m.state.value.auth.coreSignUp)
        val opened = mutableListOf<String>()
        m.auth.startCoreSignUp("https://s.test") { opened += it }
        m.auth.startCoreSignIn("https://s.test") { opened += it }
        assertEquals(listOf("core-sign-up", "core-sign-in"), backend.sent)
        assertEquals(listOf("https://id.test/auth?up", "https://id.test/auth?in"), opened)
    }

    @Test
    fun aRefusedSignUpPageIsTriedOnceMoreAndNeverTwice() {
        val m = model()
        val opened = mutableListOf<String>()
        backend.coreFinish = BackendError.Other("The sign-up page didn't open.", 401, "oidc_create_refused")
        m.auth.startCoreSignUp("https://s.test") { opened += it }
        m.auth.finishCoreSignIn("com.devswartz.notivelo:/oauth/callback?error=invalid_request&state=s")
        assertEquals(2, opened.size)
        assertNull(m.state.value.error)
        // The second answer, whatever it is, is shown: no third try.
        m.auth.finishCoreSignIn("com.devswartz.notivelo:/oauth/callback?error=invalid_request&state=s")
        assertEquals(2, opened.size)
        assertEquals("The sign-up page didn't open.", m.state.value.error)
        // A sign-in that fails the same way is never retried.
        m.auth.startCoreSignIn("https://s.test") { opened += it }
        m.auth.finishCoreSignIn("com.devswartz.notivelo:/oauth/callback?error=invalid_request&state=s")
        assertEquals(3, opened.size)
    }

    @Test
    fun aCancelledCoreSignUpSaysNothingAndIsForgotten() {
        val m = model()
        backend.coreFinish = BackendError.Other("Sign-in was cancelled.", 400, "access_denied")
        m.auth.startCoreSignUp("https://s.test") {}
        m.auth.finishCoreSignIn("com.devswartz.notivelo:/oauth/callback?error=access_denied&state=s")
        assertEquals(Phase.SignedOut, m.state.value.phase)
        assertEquals(false, m.state.value.signingIn)
        assertNull(m.state.value.error)
        // A callback that arrives later without a new start (a plain sign-in) is not taken for a sign-up.
        backend.coreFinish = null
        m.auth.finishCoreSignIn("com.devswartz.notivelo:/oauth/callback?code=c&state=s")
        assertEquals(Phase.SignedIn, m.state.value.phase)
        assertEquals(false, m.state.value.auth.signedUp)

        // Every other refusal is still said.
        val n = model()
        backend.coreFinish = BackendError.Other("The account refused this sign-in.", 400, "invalid_grant")
        n.auth.startCoreSignIn("https://s.test") {}
        n.auth.finishCoreSignIn("com.devswartz.notivelo:/oauth/callback?error=invalid_grant&state=s")
        assertEquals("The account refused this sign-in.", n.state.value.error)
        assertEquals(false, n.state.value.signingIn)
    }

    @Test
    fun afterCreateAccountTheShellSaysWhoIsSignedInAndASignInDoesNot() {
        val m = model()
        m.auth.startCoreSignIn("https://s.test") {}
        m.auth.finishCoreSignIn("com.devswartz.notivelo:/oauth/callback?code=c&state=s")
        assertEquals(Phase.SignedIn, m.state.value.phase)
        assertEquals(false, m.state.value.auth.signedUp)

        val n = model()
        n.auth.startCoreSignUp("https://s.test") {}
        n.auth.finishCoreSignIn("com.devswartz.notivelo:/oauth/callback?code=c&state=s")
        assertEquals(true, n.state.value.auth.signedUp)
        assertEquals("new@example.com", n.state.value.user?.email)
        n.auth.dismissSignedUp()
        assertEquals(false, n.state.value.auth.signedUp)
    }
}
