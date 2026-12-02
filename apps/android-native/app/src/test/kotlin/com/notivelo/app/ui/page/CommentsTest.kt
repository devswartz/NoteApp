package com.notivelo.app.ui.page

import com.notivelo.app.FakeBackend
import com.notivelo.app.data.Backend
import com.notivelo.core.CommentThread
import com.notivelo.core.ThreadComment
import com.notivelo.core.WorkspaceMember
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CommentsTest {
    private val samId = "11111111-2222-3333-4444-555555555555"
    private val members = listOf(
        WorkspaceMember("u1", "Demo User", "demo@example.com", "#f59e0b", "owner"),
        WorkspaceMember(samId, "Sam Lee", "sam@example.com", "#10b981", "member"),
    )

    private fun thread(id: String, page: String = "p1", resolved: Boolean = false, comments: Int = 1) = CommentThread(
        id = id, pageId = page, workspaceId = "w1", quote = "quote", createdBy = "u1", createdAt = "2026-12-01T10:00:00Z",
        resolved = resolved, resolvedAt = null, resolvedBy = null,
        comments = (1..comments).map { ThreadComment(id = "$id-c$it", threadId = id, authorId = "u1", body = "hi", createdAt = "2026-12-01T10:00:00Z", editedAt = null) },
    )

    @After fun reset() = PageComments.resetForTests()

    @Test fun quoteDropsObjectsAndJoinsLines() {
        assertEquals("Search feels slow on big pages", CommentQuote.of("Search feels\nslow ￼ on big pages "))
        assertNull(CommentQuote.of("￼ "))
        assertNull(CommentQuote.of(null))
        assertEquals(500, CommentQuote.of("x".repeat(800))!!.length)
    }

    @Test fun mentionsSplitIntoTextAndChips() {
        val parts = CommentMentions.parts("Ask @[Sam Lee]($samId) about it")
        assertEquals(
            listOf(CommentMentions.Part.Text("Ask "), CommentMentions.Part.Mention("Sam Lee", samId), CommentMentions.Part.Text(" about it")),
            parts,
        )
        assertEquals(listOf(CommentMentions.Part.Text("no @[mention](here)")), CommentMentions.parts("no @[mention](here)"))
    }

    @Test fun theAtQueryIsFoundBeforeTheCaret() {
        assertEquals(4 to "sa", CommentMentions.query("Ask @sa", 7))
        assertEquals(0 to "", CommentMentions.query("@", 1))
        assertNull(CommentMentions.query("mail@sa", 7))
        assertNull(CommentMentions.query("Ask @sam lee", 12))
        assertNull(CommentMentions.query("no at here", 5))
    }

    @Test fun peopleMatchByWordOrEmail() {
        assertEquals(listOf(samId), CommentMentions.matches(members, "le").map { it.id })
        assertEquals(listOf(samId), CommentMentions.matches(members, "sam@").map { it.id })
        assertEquals(2, CommentMentions.matches(members, "").size)
    }

    @Test fun pickingAPersonPutsTheMentionIn() {
        val (t, caret) = CommentMentions.insert("Ask @sa now", 4, 7, members[1])
        assertEquals("Ask @[Sam Lee]($samId)  now", t)
        assertEquals(4 + "@[Sam Lee]($samId) ".length, caret)
    }

    @Test fun answersLandInTheOpenPage() {
        PageComments.show("p1")
        PageComments.apply(CommentResult.Loaded("p1", listOf(thread("a"), thread("b", resolved = true))))
        assertTrue(PageComments.loaded)
        assertEquals(1, PageComments.openCount)
        // Another page's answer is dropped.
        PageComments.apply(CommentResult.Loaded("p2", emptyList()))
        assertEquals(2, PageComments.threads.size)
        // A new thread replaces the pending one and becomes active.
        PageComments.setPendingForTests(PendingComment("p1", "c", "quote"))
        PageComments.apply(CommentResult.Thread(thread("c")))
        assertNull(PageComments.pending)
        assertEquals("c", PageComments.activeId)
        assertEquals(listOf("a", "b", "c"), PageComments.threads.map { it.id })
        // A reply updates in place.
        PageComments.apply(CommentResult.Thread(thread("a", comments = 2)))
        assertEquals(2, PageComments.threads.first().comments.size)
        assertEquals("a", PageComments.activeId)
        PageComments.apply(CommentResult.Removed("c"))
        assertEquals(listOf("a", "b"), PageComments.threads.map { it.id })
        PageComments.apply(CommentResult.Removed("a"))
        assertEquals(listOf("b"), PageComments.threads.map { it.id })
        assertNull(PageComments.activeId)
    }

    @Test fun deletingTheLastCommentRemovesTheThread() {
        val calls = mutableListOf<String>()
        val backend = object : Backend by FakeBackend() {
            override fun deleteComment(commentId: String): Boolean {
                calls += "delete $commentId"
                return commentId == "a-c1"
            }
            override fun pageComments(pageId: String): List<CommentThread> {
                calls += "list $pageId"
                return listOf(thread("b"))
            }
        }
        assertEquals(CommentResult.Removed("a"), PageComments.run(backend, CommentOp.Delete("p1", "a", "a-c1")))
        assertEquals(CommentResult.Loaded("p1", listOf(thread("b"))), PageComments.run(backend, CommentOp.Delete("p1", "b", "b-c2")))
        assertEquals(listOf("delete a-c1", "delete b-c2", "list p1"), calls)
        assertNull(PageComments.run(backend, CommentOp.Unmark("a")))
    }

    @Test fun focusOpensOnlyOpenThreads() {
        PageComments.show("p1")
        PageComments.apply(CommentResult.Loaded("p1", listOf(thread("a"), thread("b", resolved = true))))
        PageComments.focus("b")
        assertNull(PageComments.panel)
        PageComments.focus("a")
        assertEquals("comments", PageComments.panel)
        assertEquals("a", PageComments.activeId)
    }
}
