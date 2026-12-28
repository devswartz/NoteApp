package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.app.ui.settings.DeleteStep
import com.notivelo.app.ui.settings.DeletionRules
import com.notivelo.app.ui.settings.DeletionText
import com.notivelo.app.ui.settings.PasswordRules
import com.notivelo.core.AccountDeletionPreview
import com.notivelo.core.DataExportFile
import com.notivelo.core.DeletionWorkspace
import com.notivelo.core.SignedIn
import com.notivelo.core.TransferredWorkspace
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

/** The fake with the account calls Settings makes; each answer or failure is set by the test. */
class AccountBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var passwordFailure: BackendError? = null
    var exportFailure: BackendError? = null
    var deleteFailure: BackendError? = null
    var preview = AccountDeletionPreview(emptyList(), emptyList(), emptyList(), emptyList(), 0u)
    val account = mutableListOf<String>()

    override fun changePassword(currentPassword: String, newPassword: String): SignedIn {
        account += "password:$currentPassword>$newPassword"
        passwordFailure?.let { throw it }
        return SignedIn(user = demoUser, refreshToken = "rt-after-password")
    }

    override fun exportMyData(): DataExportFile {
        account += "export"
        exportFailure?.let { throw it }
        return DataExportFile(bytes = byteArrayOf(1, 2, 3), filename = "Notivelo data - Demo.zip")
    }

    override fun accountDeletionPreview(): AccountDeletionPreview = preview

    override fun deleteAccount(password: String) {
        account += "delete:$password"
        deleteFailure?.let { throw it }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class AccountTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: AccountBackend
    private val sharedPage = "https://id.example.test/account/delete?app=notivelo&return_to=https%3A%2F%2Fapp.example.test%2F"

    private fun sharedPreview(url: String?) = AccountDeletionPreview(
        emptyList(), emptyList(), emptyList(), emptyList(), 0u,
        deleteConfirm = "shared", sharedDeleteUrl = url, sharedProvider = "Notivelo account",
    )

    @Test
    fun aSharedAccountOffersTheServersPageAndNeverThePassword() {
        backend.preview = sharedPreview(sharedPage)
        val m = model()
        m.account.loadDeletionPreview()
        // The card already knows, before the dialog opens.
        assertEquals(DeleteStep.Shared(sharedPage), m.state.value.account.deletion.step)
        assertFalse(m.state.value.account.deletion.open)
        m.account.openDeleteAccount()
        val d = m.state.value.account.deletion
        assertTrue(d.open)
        assertEquals(DeleteStep.Shared(sharedPage), d.step)
        // No password is ever sent for it.
        m.account.deleteAccount("secret")
        assertTrue(backend.account.isEmpty())
        assertEquals(Phase.SignedIn, m.state.value.phase)
        m.account.closeDeleteAccount()
        assertFalse(m.state.value.account.deletion.open)
        assertTrue(m.state.value.account.deletion.step.isShared)
    }

    @Test
    fun aSharedAccountWithoutAUsableAddressSaysSoAndKeepsThePasswordFormAway() {
        for (bad in listOf(null, "", "http://id.example.test/account/delete", "notivelo://account/delete", "/account/delete")) {
            assertEquals(bad.toString(), DeleteStep.SharedUnavailable, DeletionRules.step("shared", bad))
        }
        // An older server or a password account: as before.
        assertEquals(DeleteStep.Password, DeletionRules.step(null, null))
        assertEquals(DeleteStep.Password, DeletionRules.step("password", sharedPage))
        assertEquals(DeleteStep.Password, DeletionRules.step("reauth", sharedPage))

        backend.preview = sharedPreview(null)
        val m = model()
        m.account.openDeleteAccount()
        assertEquals(DeleteStep.SharedUnavailable, m.state.value.account.deletion.step)
        m.account.deleteAccount("secret")
        assertTrue(backend.account.isEmpty())
    }

    @Test
    fun aRefusalBecauseTheAccountIsSharedSwitchesToTheSharedPage() {
        // The preview said nothing (an older answer), the server then refuses the password with delete_at_core.
        backend.deleteFailure = BackendError.Other("Delete this account on its own page.", 409, "delete_at_core")
        val m = model()
        m.account.openDeleteAccount()
        assertEquals(DeleteStep.Password, m.state.value.account.deletion.step)
        backend.preview = sharedPreview(sharedPage)
        m.account.deleteAccount("secret")
        val d = m.state.value.account.deletion
        assertTrue(d.open)
        assertNull(d.error)
        assertFalse(d.busy)
        assertEquals(DeleteStep.Shared(sharedPage), d.step)
        assertEquals(Phase.SignedIn, m.state.value.phase)
    }

    private lateinit var store: MemoryStore

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = AccountBackend()
        store = MemoryStore(refreshToken = "t")
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, store, dispatcher)

    @Test
    fun passwordRulesMatchTheWebForm() {
        assertNull(PasswordRules.error("", ""))
        assertEquals("At least 8 characters", PasswordRules.error("short", ""))
        assertEquals("Passwords don't match", PasswordRules.error("longenough", "longenougx"))
        assertNull(PasswordRules.error("longenough", "longenough"))
        assertEquals("At most 72 characters", PasswordRules.error("x".repeat(73), ""))
        assertFalse(PasswordRules.canSubmit("", "longenough", "longenough"))
        assertFalse(PasswordRules.canSubmit("old", "longenough", ""))
        assertTrue(PasswordRules.canSubmit("old", "longenough", "longenough"))
    }

    @Test
    fun changingThePasswordKeepsTheNewSession() {
        val m = model()
        m.account.changePassword("old", "newpassword")
        assertEquals(listOf("password:old>newpassword"), backend.account)
        assertEquals("rt-after-password", store.refreshToken)
        assertEquals(1, m.state.value.account.password.changes)
        assertFalse(m.state.value.account.password.busy)
        assertEquals("Password changed. Other devices have been signed out.", m.state.value.notice)
    }

    @Test
    fun aRefusedPasswordShowsUnderTheForm() {
        backend.passwordFailure = BackendError.Other("Current password is wrong")
        val m = model()
        m.account.changePassword("nope", "newpassword")
        val pw = m.state.value.account.password
        assertEquals("Current password is wrong", pw.error)
        assertFalse(pw.busy)
        assertEquals(0, pw.changes)
        assertEquals("rt-rotated", store.refreshToken)
    }

    @Test
    fun aTooShortPasswordIsNeverSent() {
        val m = model()
        m.account.changePassword("old", "short")
        assertTrue(backend.account.isEmpty())
    }

    @Test
    fun theExportComesBackToShareThenIsCleared() {
        val m = model()
        m.account.exportMyData()
        val f = m.state.value.account.export.file
        assertNotNull(f)
        assertEquals("Notivelo data - Demo.zip", f!!.name)
        assertEquals(3, f.bytes.size)
        m.account.clearExport()
        assertNull(m.state.value.account.export.file)
    }

    @Test
    fun aFailedExportToastsAndStopsBusy() {
        backend.exportFailure = BackendError.Other("Unlock your locked pages first.")
        val m = model()
        m.account.exportMyData()
        assertFalse(m.state.value.account.export.busy)
        assertEquals("Unlock your locked pages first.", m.state.value.notice)
    }

    @Test
    fun deletingTheAccountSignsOut() {
        backend.preview = AccountDeletionPreview(listOf(DeletionWorkspace("w1", "Solo")), emptyList(), emptyList(), emptyList(), 2u)
        val m = model()
        m.account.openDeleteAccount()
        assertTrue(m.state.value.account.deletion.open)
        assertEquals(1, m.state.value.account.deletion.preview?.deletedWorkspaces?.size)
        m.account.deleteAccount("secret")
        assertEquals(listOf("delete:secret"), backend.account)
        assertEquals(Phase.SignedOut, m.state.value.phase)
        assertNull(store.refreshToken)
    }

    @Test
    fun aWrongPasswordKeepsTheDialogOpenWithTheMessage() {
        backend.deleteFailure = BackendError.Other("Wrong password")
        val m = model()
        m.account.openDeleteAccount()
        m.account.deleteAccount("bad")
        val d = m.state.value.account.deletion
        assertTrue(d.open)
        assertEquals("Wrong password", d.error)
        assertFalse(d.busy)
        assertEquals("rt-rotated", store.refreshToken)
    }

    @Test
    fun theDeletionSentencesNameWhatHappensToEachWorkspace() {
        val p = AccountDeletionPreview(
            deletedWorkspaces = listOf(DeletionWorkspace("a", "Solo")),
            transferredWorkspaces = listOf(TransferredWorkspace("b", "Team", "Ann")),
            sharedOwnership = listOf(DeletionWorkspace("c", "Joint")),
            leftWorkspaces = listOf(DeletionWorkspace("d", "Theirs"), DeletionWorkspace("e", "Other")),
            privateNotebooks = 1u,
        )
        val lines = DeletionText.lines(p)
        assertEquals(4, lines.size)
        assertEquals("Handed over:", lines[1].first)
        assertEquals(" “Team” to Ann.", lines[1].second)
        assertEquals(" “Theirs”, “Other”.", lines[3].second)
        assertTrue(DeletionText.lines(AccountDeletionPreview(emptyList(), emptyList(), emptyList(), emptyList(), 0u)).isEmpty())
        // A workspace nobody else is in is deleted with the account, not "for everyone"; an older server doesn't say (= for everyone).
        val mixed = p.copy(deletedWorkspaces = listOf(DeletionWorkspace("a", "Team", true), DeletionWorkspace("f", "Mine", false), DeletionWorkspace("g", "Old")))
        assertEquals(listOf("Team", "Old"), DeletionText.forEveryone(mixed))
        assertEquals(listOf("Mine"), DeletionText.alone(mixed))
        assertTrue(DeletionText.lines(mixed)[0].second.endsWith(": “Team”, “Old”."))
        val onlyMine = p.copy(deletedWorkspaces = listOf(DeletionWorkspace("f", "Mine", false)))
        assertEquals("Handed over:", DeletionText.lines(onlyMine)[0].first)
    }

    @Test
    fun signingOutKeepsTheDeviceLook() {
        store.theme = "dark"
        val m = model()
        m.account.setAccent("pink")
        m.signOut()
        assertEquals("dark", m.state.value.account.theme)
        assertEquals("pink", m.state.value.account.accent)
        assertEquals(Phase.SignedOut, m.state.value.phase)
    }
}
