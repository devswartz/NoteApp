package com.notivelo.app

import com.notivelo.app.data.AppState
import com.notivelo.app.data.Phase
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskList
import com.notivelo.app.ui.palette.DeepLink
import com.notivelo.app.ui.palette.DeepLink.Target
import com.notivelo.app.ui.palette.DeepLinkFollower
import com.notivelo.core.Tree
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class LinkRecorder : ShellActions {
    val calls = mutableListOf<String>()
    override fun selectWorkspace(id: String) { calls += "ws:$id" }
    override fun openPage(id: String) { calls += "page:$id" }
    override fun goNotes() { calls += "notes" }
    var kept = false
    override fun openWorkspacePlace(id: String): Boolean { calls += "place:$id"; return kept }
    override fun showTasksAs(calendar: Boolean) { calls += if (calendar) "calendar" else "list" }
    override fun goTasks() { calls += "tasks" }
    override fun selectTaskList(list: TaskList) { calls += "list:${list.name}" }
    override fun openTask(id: String?) { calls += "task:$id" }
    override fun openSettings() { calls += "settings" }
    override val extras = object : com.notivelo.app.ui.workspace.ExtrasActions {
        override fun openJoin(token: String?) { calls += "join:$token" }
    }
}

/** Deep links (notivelo:// and the web address) and how they are followed. */
class DeepLinkTest {
    @Test fun `parses the custom scheme and the web address`() {
        assertEquals(DeepLink(null, Target.Page("p1")), DeepLink.parse("notivelo://page/p1"))
        assertEquals(DeepLink("w1", Target.Page("p1")), DeepLink.parse("notivelo://w/w1/p/p1"))
        assertEquals(DeepLink("w1", Target.Page("p1")), DeepLink.parse("https://app.notiveloapp.com/w/w1/p/p1"))
        assertEquals(DeepLink("w1", Target.Tasks("upcoming")), DeepLink.parse("https://app.notiveloapp.com/w/w1/tasks/upcoming"))
        assertEquals(DeepLink("w1", Target.Tasks("today")), DeepLink.parse("notivelo://w/w1/tasks"))
        assertEquals(DeepLink("w1", Target.Task("t9")), DeepLink.parse("https://app.notiveloapp.com/w/w1/tasks/today?task=t9"))
        assertEquals(DeepLink("w1", Target.Settings), DeepLink.parse("notivelo://w/w1/settings?scope=personal"))
        assertEquals(DeepLink("w1", Target.Trash), DeepLink.parse("notivelo://w/w1/trash"))
        assertEquals(DeepLink("w1", Target.Notes), DeepLink.parse("notivelo://w/w1"))
    }

    @Test fun `other links are not ours`() {
        assertNull(DeepLink.parse("https://app.notiveloapp.com/"))
        assertNull(DeepLink.parse("notivelo://login"))
        assertNull(DeepLink.parse("not a url at all"))
    }

    private fun signedIn(ws: String? = "w1", tree: Tree? = Tree(emptyList(), emptyList(), emptyList()), others: List<String> = listOf("w1", "w2")) =
        AppState(phase = Phase.SignedIn, workspaces = others.map { workspace(it) }, workspaceId = ws, tree = tree)

    @Test fun `waits for sign in and the tree then opens the page`() {
        val rec = LinkRecorder()
        val f = DeepLinkFollower(rec) { }
        f.set(DeepLink("w1", Target.Page("p1")))
        assertFalse(f.onState(AppState(phase = Phase.Loading)))
        assertFalse(f.onState(signedIn(tree = null)))
        assertTrue(f.onState(signedIn()))
        assertEquals(listOf("page:p1"), rec.calls)
        assertTrue(f.onState(signedIn()))
        assertEquals(1, rec.calls.size)
    }

    @Test fun `switches workspace once then follows`() {
        val rec = LinkRecorder()
        val f = DeepLinkFollower(rec) { }
        f.set(DeepLink("w2", Target.Task("t1")))
        assertFalse(f.onState(signedIn()))
        assertFalse(f.onState(signedIn()))
        assertFalse(f.onState(signedIn("w2", tree = null)))
        assertTrue(f.onState(signedIn("w2")))
        assertEquals(listOf("ws:w2", "tasks", "list:Today", "task:t1"), rec.calls)
    }

    @Test fun `a workspace the user is not in is refused`() {
        var refused = 0
        val rec = LinkRecorder()
        val f = DeepLinkFollower(rec) { refused++ }
        f.set(DeepLink("zz", Target.Notes))
        assertTrue(f.onState(signedIn()))
        assertEquals(1, refused)
        assertTrue(rec.calls.isEmpty())
    }

    @Test fun `a link to a workspace alone opens the place kept for it, else Notes`() {
        val rec = LinkRecorder()
        val f = DeepLinkFollower(rec) { }
        f.set(DeepLink("w2", Target.Notes))
        f.onState(signedIn())
        assertTrue(f.onState(signedIn(ws = "w2")))
        assertEquals(listOf("place:w2", "ws:w2", "place:w2", "notes"), rec.calls)

        rec.calls.clear()
        rec.kept = true
        f.set(DeepLink("w1", Target.Notes))
        assertTrue(f.onState(signedIn()))
        assertEquals(listOf("place:w1"), rec.calls)

        // In another workspace: the kept place opens with no switch first (the switch's notebook would be kept in its stead).
        rec.calls.clear()
        f.set(DeepLink("w2", Target.Notes))
        assertFalse(f.onState(signedIn(tree = null)))
        assertTrue(f.onState(signedIn()))
        assertEquals(listOf("place:w2"), rec.calls)
    }

    @Test fun `signed out drops the link`() {
        val f = DeepLinkFollower(LinkRecorder()) { }
        f.set(DeepLink(null, Target.Notes))
        assertTrue(f.onState(AppState(phase = Phase.SignedOut)))
        assertFalse(f.pending)
    }

    @Test fun `task list names map to lists and calendar opens My Tasks as a calendar`() {
        val rec = LinkRecorder()
        val f = DeepLinkFollower(rec) { }
        f.set(DeepLink("w1", Target.Tasks("upcoming"))); f.onState(signedIn())
        f.set(DeepLink("w1", Target.Tasks("calendar"))); f.onState(signedIn())
        assertEquals(listOf("tasks", "list:Upcoming", "tasks", "list:My", "calendar"), rec.calls)
    }

    @Test fun `invite and shared page links are read`() {
        assertEquals(DeepLink(null, Target.Invite("tok1")), DeepLink.parse("https://app.notiveloapp.com/invite/tok1"))
        assertEquals(DeepLink(null, Target.Invite("tok1")), DeepLink.parse("https://app.notiveloapp.com/invites/tok1?x=1"))
        assertEquals(DeepLink(null, Target.Invite("tok1")), DeepLink.parse("notivelo://invite/tok1"))
        assertEquals(DeepLink(null, Target.Shared("p7")), DeepLink.parse("https://app.notiveloapp.com/shared/p7"))
        assertNull(DeepLink.parse("https://app.notiveloapp.com/invite"))
    }

    @Test fun `an invite opens the join dialog and a shared page opens the page`() {
        val rec = LinkRecorder()
        val f = DeepLinkFollower(rec) { }
        f.set(DeepLink(null, Target.Invite("tok1"))); assertTrue(f.onState(signedIn()))
        f.set(DeepLink(null, Target.Shared("p7"))); assertTrue(f.onState(signedIn()))
        assertEquals(listOf("join:tok1", "page:p7"), rec.calls)
    }
}
