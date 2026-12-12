package com.notivelo.app

import com.notivelo.app.data.AVATAR_COLORS
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.app.data.SettingsSection
import com.notivelo.app.data.profileChanges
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

@OptIn(ExperimentalCoroutinesApi::class)
class SettingsTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FakeBackend
    private lateinit var store: MemoryStore

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FakeBackend()
        store = MemoryStore(refreshToken = "t")
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun model() = AppViewModel(backend, store, dispatcher)

    @Test
    fun profileChangesAreWhatDiffers() {
        assertNull(profileChanges(demoUser, "Demo User", "#f59e0b"))
        assertNull(profileChanges(demoUser, "   ", "#F59E0B"))
        assertEquals("Ann" to null, profileChanges(demoUser, " Ann ", "#f59e0b"))
        assertEquals(null to "#ef4444", profileChanges(demoUser, "Demo User", "#ef4444"))
        assertTrue(demoUser.color in AVATAR_COLORS)
    }

    @Test
    fun theCalendarFeedButtonOpensNotificationsSettings() {
        val vm = model()
        vm.openCalendarFeed()
        assertEquals(SettingsSection.Notifications, vm.state.value.settings?.section)
    }

    @Test
    fun settingsOpensAndGoesBackStepByStep() {
        val vm = model()
        assertNull(vm.state.value.settings)
        vm.openSettings()
        assertNull(vm.state.value.settings?.section)
        vm.openSettingsSection(SettingsSection.Profile)
        assertEquals(SettingsSection.Profile, vm.state.value.settings?.section)
        vm.settingsBack()
        assertNotNull(vm.state.value.settings)
        assertNull(vm.state.value.settings?.section)
        vm.settingsBack()
        assertNull(vm.state.value.settings)
        vm.openSettings()
        vm.goTasks()
        assertNull(vm.state.value.settings)
        vm.openSettings()
        vm.closeSettings()
        assertNull(vm.state.value.settings)
    }

    @Test
    fun savingTheProfileSendsOnlyWhatChangedAndReloadsTheUser() {
        val vm = model()
        vm.openSettings()
        vm.saveProfile("Ann", "#f59e0b")
        assertEquals(listOf<Pair<String?, String?>>("Ann" to null), backend.profileCalls)
        val s = vm.state.value
        assertEquals("Ann", s.user?.name)
        assertEquals("Profile updated", s.notice)
        assertFalse(s.settings!!.saving)
    }

    @Test
    fun savingNothingOrABlankNameSendsNothing() {
        val vm = model()
        vm.openSettings()
        vm.saveProfile("Demo User", "#f59e0b")
        vm.saveProfile("  ", "#f59e0b")
        assertTrue(backend.profileCalls.isEmpty())
    }

    @Test
    fun aRefusedSaveKeepsTheUserAndSaysWhy() {
        val vm = model()
        vm.openSettings()
        backend.failProfile = BackendError.Other("Name is too long")
        vm.saveProfile("Ann", "#ef4444")
        val s = vm.state.value
        assertEquals("Demo User", s.user?.name)
        assertEquals("Name is too long", s.notice)
        assertFalse(s.settings!!.saving)
    }

    @Test
    fun offlineSaysSo() {
        val vm = model()
        backend.failProfile = BackendError.Offline("x")
        vm.saveProfile("Ann", "#f59e0b")
        assertEquals("Can't reach the server. Check your connection.", vm.state.value.notice)
    }

    @Test
    fun anEndedSessionSignsOut() {
        val vm = model()
        backend.failProfile = BackendError.SignedOut
        vm.saveProfile("Ann", "#f59e0b")
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertNull(store.refreshToken)
    }
}
