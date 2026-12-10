package com.notivelo.app

import com.notivelo.app.ui.notifications.MentionRules
import com.notivelo.app.ui.palette.DeepLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class MentionRulesTest {
    @Test fun oneMentionNamesThePageElseTheTitle() {
        assertEquals("You were mentioned in “Roadmap”", MentionRules.text(1, "Roadmap", "Ann mentioned you in “Roadmap”"))
        assertEquals("Ann mentioned you", MentionRules.text(1, null, "Ann mentioned you"))
    }

    @Test fun severalMentionsCountAndNameTheNewest() {
        assertEquals("3 new mentions · newest in “Roadmap”", MentionRules.text(3, "Roadmap", "x"))
        assertEquals("2 new mentions", MentionRules.text(2, null, "x"))
        assertEquals("2 new mentions", MentionRules.text(2, " ", "x"))
    }

    @Test fun theFirstMarkerIsADayBackAndAStoredOneIsKept() {
        val now = Instant.parse("2026-12-08T10:15:30.123Z")
        assertEquals("2026-12-07T10:15:30.123Z", MentionRules.seenAfter(null, now))
        assertEquals("2026-12-07T10:15:30.123Z", MentionRules.seenAfter("", now))
        assertEquals("2026-12-08T09:00:00.000Z", MentionRules.seenAfter("2026-12-08T09:00:00.000Z", now))
        assertEquals("2026-12-08T10:00:00.000Z", MentionRules.iso(Instant.parse("2026-12-08T10:00:00Z")))
    }

    @Test fun catchUpRunsAtMostOncePer30Seconds() {
        assertTrue(MentionRules.shouldCheck(null, 1_000))
        assertFalse(MentionRules.shouldCheck(1_000, 1_000 + 29_999))
        assertTrue(MentionRules.shouldCheck(1_000, 1_000 + 30_000))
        assertTrue(MentionRules.shouldCheck(50_000, 1_000))
    }

    @Test fun openGoesToTheLinkElseThePage() {
        assertEquals("/w/ws/p/pg?thread=t1", MentionRules.link("/w/ws/p/pg?thread=t1", "pg"))
        assertEquals("/page/pg", MentionRules.link(null, "pg"))
        assertNull(MentionRules.link(null, null))
        val n = MentionRules.notice(1, "n1", "Ann mentioned you in “Roadmap”", "Roadmap", null, "pg")
        assertEquals("You were mentioned in “Roadmap”", n.text)
        assertEquals("/page/pg", n.link)
    }

    @Test fun theRouterOpensAMentionLinkWithAThread() {
        assertEquals(DeepLink("ws", DeepLink.Target.Page("pg")), DeepLink.parse("/w/ws/p/pg?thread=t1"))
        assertEquals(DeepLink("ws", DeepLink.Target.Page("pg")), DeepLink.parse("https://app.notiveloapp.com/w/ws/p/pg?thread=t1"))
        assertEquals(DeepLink(null, DeepLink.Target.Page("pg")), DeepLink.parse("/page/pg"))
    }
}
