package com.notivelo.app.ui.page

import com.notivelo.app.data.ShellActions
import com.notivelo.core.BoxContent
import com.notivelo.core.PageVersion
import com.notivelo.core.WorkspaceMember
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

class VersionHistoryTest {
    private val ops = mutableListOf<VersionOp>()
    private val actions = object : ShellActions {
        override fun versions(op: VersionOp) {
            ops += op
        }
    }

    private fun version(id: String, reason: String = "auto", author: String? = "u1") =
        PageVersion(id = id, title = "Plan", authorId = author, reason = reason, at = "2026-12-01T14:05:00Z", createdAt = "2026-12-01T14:06:00Z")

    @After fun reset() = PageVersions.resetForTests()

    @Test fun openingLoadsAndSelectsTheNewest() {
        PageVersions.open("p1", actions)
        assertEquals(listOf<VersionOp>(VersionOp.Load("p1")), ops)
        assertNull(PageVersions.list)
        PageVersions.apply(VersionOp.Load("p1"), listOf(version("v2"), version("v1")), actions)
        assertEquals("v2", PageVersions.selected)
        assertEquals(VersionOp.Preview("p1", "v2"), ops.last())
        // A stale preview (another version) is dropped; the selected one lands.
        PageVersions.apply(VersionOp.Preview("p1", "v1"), listOf(BoxContent(null, emptyList())), actions)
        assertNull(PageVersions.preview)
        PageVersions.apply(VersionOp.Preview("p1", "v2"), emptyList<BoxContent>(), actions)
        assertEquals(emptyList<BoxContent>(), PageVersions.preview)
    }

    @Test fun restoreClosesWhenDoneAndFailureFreesTheButton() {
        PageVersions.open("p1", actions)
        PageVersions.apply(VersionOp.Load("p1"), listOf(version("v1")), actions)
        PageVersions.startRestore(actions)
        assertTrue(PageVersions.busy)
        PageVersions.startRestore(actions)
        assertEquals(1, ops.count { it is VersionOp.Restore })
        PageVersions.failed(VersionOp.Restore("v1"))
        assertFalse(PageVersions.busy)
        PageVersions.apply(VersionOp.Restore("v1"), Unit, actions)
        assertNull(PageVersions.openFor)
    }

    @Test fun rowsSayWhoAndWhy() {
        val members = listOf(WorkspaceMember("u1", "Sam", "sam@example.com", "#10b981", "member"))
        assertEquals("Sam · 5m ago · before restore", PageVersions.meta(version("a", "restore"), members, "5m ago"))
        assertEquals("Unknown · 1h ago · saved", PageVersions.meta(version("a", "manual", null), members, "1h ago"))
        assertEquals("Sam · now", PageVersions.meta(version("a"), members, "now"))
        assertTrue(PageVersions.when_("2026-12-01T14:05:00Z", ZoneId.of("UTC")).endsWith("14:05"))
        assertEquals("nope", PageVersions.when_("nope", ZoneId.of("UTC")))
    }
}
