package com.notivelo.app

import com.notivelo.app.data.SettingsSection
import com.notivelo.app.ui.settings.AdminStatsRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

class AdminStatsTest {
    @Test
    fun adminStatsShowOnlyForAServerAdmin() {
        assertFalse(SettingsSection.AdminStats in SettingsSection.of(false))
        assertTrue(SettingsSection.AdminStats in SettingsSection.of(false, admin = true))
        assertEquals(listOf("Account", "App", "Server"), SettingsSection.groups(false, admin = true))
        assertEquals(listOf("Workspace"), SettingsSection.groups(true, admin = true))
        assertFalse(SettingsSection.AdminStats in SettingsSection.of(true, admin = true))
    }

    @Test
    fun numbersReadPlainly() {
        assertEquals("3 d 4 h", AdminStatsRules.uptime((3uL * 86_400uL) + (4uL * 3_600uL) + 59uL))
        assertEquals("4 h 12 min", AdminStatsRules.uptime(4uL * 3_600uL + 12uL * 60uL))
        assertEquals("0 min", AdminStatsRules.uptime(30uL))
        assertEquals("12,345", AdminStatsRules.count(12_345uL))
        assertEquals("12.3 MB", AdminStatsRules.megabytes(12_340_000uL))
        assertEquals("4.2 ms", AdminStatsRules.ms(4.24))
        assertEquals("2 Dec 2026, 14:05", AdminStatsRules.since("2026-12-02T14:05:00Z", ZoneId.of("UTC")))
        assertEquals("not a date", AdminStatsRules.since("not a date"))
    }
}
