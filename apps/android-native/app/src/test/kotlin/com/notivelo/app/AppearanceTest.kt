package com.notivelo.app

import androidx.compose.ui.graphics.Color
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.look.Palettes
import com.notivelo.app.look.ThemeMode
import com.notivelo.app.ui.settings.Accents
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AppearanceTest {
    private val dispatcher = UnconfinedTestDispatcher()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    @Test
    fun themeNamesMapToModes() {
        assertEquals(ThemeMode.Light, Accents.themeMode("light"))
        assertEquals(ThemeMode.Dark, Accents.themeMode("dark"))
        assertEquals(ThemeMode.System, Accents.themeMode("system"))
        assertEquals(ThemeMode.Hybrid, Accents.themeMode("hybrid"))
        assertEquals(ThemeMode.Hybrid, Accents.themeMode(null))
        assertEquals(ThemeMode.Hybrid, Accents.themeMode("neon"))
    }

    @Test
    fun blueAndUnknownAccentsLeaveThePaletteAlone() {
        assertSame(Palettes.light, Accents.apply(Palettes.light, "blue"))
        assertSame(Palettes.dark, Accents.apply(Palettes.dark, null))
        assertSame(Palettes.dark, Accents.apply(Palettes.dark, "chartreuse"))
    }

    @Test
    fun anAccentRecolorsOnlyTheAccentTokens() {
        val light = Accents.apply(Palettes.light, "purple")
        assertEquals(Color(0xFF7E22CE), light.accent)
        assertEquals(Color(0xFF7E22CE), light.accentSolid)
        assertEquals(Color(0xFFC084FC), light.accentInverse)
        assertEquals(Palettes.light.bg, light.bg)
        assertEquals(Palettes.light.text, light.text)
        val dark = Accents.apply(Palettes.dark, "purple")
        assertEquals(Color(0xFFC084FC), dark.accent)
        assertEquals(Color(0xFF9333EA), dark.accentSolid)
        assertEquals(0.15f, dark.bgActive.alpha, 0.001f)
        assertEquals(0.09f, light.bgActive.alpha, 0.001f)
    }

    @Test
    fun everyAccentHasFiveColoursPerPaletteExceptBlue() {
        assertEquals(8, Accents.all.size)
        for (a in Accents.all.drop(1)) {
            assertEquals(a.id, 5, a.light.size)
            assertEquals(a.id, 5, a.dark.size)
        }
        assertEquals("blue", Accents.all.first().id)
    }

    @Test
    fun theThemeAndAccentAreKeptOnTheDevice() {
        val store = MemoryStore(refreshToken = null)
        val model = AppViewModel(FakeBackend(), store, dispatcher)
        assertEquals("hybrid", model.state.value.account.theme)
        model.account.setTheme("light")
        model.account.setAccent("teal")
        assertEquals("light", store.theme)
        assertEquals("teal", store.accent)
        assertEquals("light", model.state.value.account.theme)
        assertEquals("teal", model.state.value.account.accent)
        model.account.setTheme("sepia")
        model.account.setAccent("chartreuse")
        assertEquals("light", model.state.value.account.theme)
        assertEquals("blue", model.state.value.account.accent)
    }

    @Test
    fun aStoredThemeIsThereAtStart() {
        val store = MemoryStore(refreshToken = null, theme = "dark")
        store.accent = "red"
        val model = AppViewModel(FakeBackend(), store, dispatcher)
        assertEquals("dark", model.state.value.account.theme)
        assertEquals("red", model.state.value.account.accent)
    }
}
