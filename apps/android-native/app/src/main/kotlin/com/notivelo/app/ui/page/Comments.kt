package com.notivelo.app.ui.page

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notivelo.app.data.Backend
import com.notivelo.core.CommentThread
import com.notivelo.core.WorkspaceMember

/**
 * Comments on a page (the web's `collabComments.ts` + `collabCommentsPanel.tsx`): threads anchored by a `comment` mark on the
 * text, listed in the page side panel (PagePanel.kt). The calls go through [com.notivelo.app.data.ShellActions.comments]
 * (AppViewModel runs [PageComments.run] off the main thread and hands the result to [PageComments.apply]).
 */
sealed interface CommentOp {
    data class Load(val pageId: String) : CommentOp
    data class Add(val pageId: String, val threadId: String, val quote: String, val body: String) : CommentOp
    data class Reply(val threadId: String, val body: String) : CommentOp
    data class Resolve(val threadId: String, val resolved: Boolean) : CommentOp
    data class Edit(val commentId: String, val body: String) : CommentOp
    data class Delete(val pageId: String, val threadId: String, val commentId: String) : CommentOp
    data class DeleteThread(val threadId: String) : CommentOp

    /** Take a thread's anchor off the page's text (a cancelled new comment, a deleted thread): no server call. */
    data class Unmark(val threadId: String) : CommentOp
}

sealed interface CommentResult {
    data class Loaded(val pageId: String, val threads: List<CommentThread>) : CommentResult
    data class Thread(val thread: CommentThread) : CommentResult

    /** The thread is gone: its anchor comes off the text too. */
    data class Removed(val threadId: String) : CommentResult
}

/** A thread started on the selection, waiting for its first comment (the anchor is on the text already). */
data class PendingComment(val pageId: String?, val threadId: String, val quote: String)

/** The selected text as a thread's quote: objects dropped, lines joined, at most 500 characters (the server's cut); null when empty. */
object CommentQuote {
    fun of(selected: String?): String? {
        val t = (selected ?: return null).replace("￼", "").replace(' ', ' ').replace('\n', ' ').replace(Regex("\\s+"), " ").trim()
        return t.take(500).ifEmpty { null }
    }
}

/** `@[Name](userId)` in comment bodies (the server notifies the people mentioned). Pure, for the tests. */
object CommentMentions {
    private val RE = Regex("@\\[([^\\]\\n]{1,100})\\]\\(([0-9a-fA-F-]{36})\\)")

    sealed interface Part {
        data class Text(val text: String) : Part
        data class Mention(val name: String, val userId: String) : Part
    }

    /** A body as text and mention chips. */
    fun parts(body: String): List<Part> {
        val out = mutableListOf<Part>()
        var at = 0
        for (m in RE.findAll(body)) {
            if (m.range.first > at) out += Part.Text(body.substring(at, m.range.first))
            out += Part.Mention(m.groupValues[1], m.groupValues[2])
            at = m.range.last + 1
        }
        if (at < body.length) out += Part.Text(body.substring(at))
        return out
    }

    /** The `@query` being typed before [caret]: where its `@` is and the query; null when the caret is not in one. */
    fun query(text: String, caret: Int): Pair<Int, String>? {
        val end = caret.coerceIn(0, text.length)
        var i = end - 1
        while (i >= 0) {
            val c = text[i]
            if (c == '@') {
                if (i > 0 && !text[i - 1].isWhitespace()) return null
                val q = text.substring(i + 1, end)
                return if (q.length <= 30) i to q else null
            }
            if (c.isWhitespace() || c == '[' || c == ']' || c == '(' || c == ')') return null
            i--
        }
        return null
    }

    /** People for a query: names or emails starting a word with it, at most 6. */
    fun matches(members: List<WorkspaceMember>, query: String): List<WorkspaceMember> {
        val q = query.lowercase()
        return members.filter { m ->
            q.isEmpty() || m.name.lowercase().split(' ').any { it.startsWith(q) } || m.name.lowercase().startsWith(q) || m.email.lowercase().startsWith(q)
        }.take(6)
    }

    /** Put [member] in for the `@query` at [start]..[caret]: the new text and the caret after the mention and a space. */
    fun insert(text: String, start: Int, caret: Int, member: WorkspaceMember): Pair<String, Int> {
        val name = member.name.replace("]", "").replace("\n", " ").take(100).ifEmpty { member.email }
        val token = "@[$name](${member.id}) "
        val end = caret.coerceIn(start, text.length)
        return (text.substring(0, start) + token + text.substring(end)) to (start + token.length)
    }
}

/** The open page's threads, the pending new one, the active thread and the side panel (Compose state). */
object PageComments {
    var pageId by mutableStateOf<String?>(null)
        private set
    var threads by mutableStateOf<List<CommentThread>>(emptyList())
        private set
    var loaded by mutableStateOf(false)
        private set
    var pending by mutableStateOf<PendingComment?>(null)
        private set
    var activeId by mutableStateOf<String?>(null)
    var showResolved by mutableStateOf(false)

    /** The page side panel: null (closed), "tasks" or "comments". */
    var panel by mutableStateOf<String?>(null)

    /** Where the actions go (PageScreen sets it while a page is on screen). */
    var actions: com.notivelo.app.data.ShellActions? = null

    /** A page is on screen: forget another page's threads. */
    fun show(page: String) {
        if (pageId == page) return
        pageId = page
        threads = emptyList()
        loaded = false
        pending = null
        activeId = null
        showResolved = false
    }

    val openCount: Int get() = threads.count { !it.resolved }

    /** The Comment button (floating bar, selection menu): anchor a new thread on the selection and open the composer. */
    fun startOnSelection(): Boolean {
        val id = com.notivelo.core.newCommentThreadId()
        val quote = com.notivelo.app.edit.EditorFocus.startComment(id) ?: return false
        pending?.let { actions?.comments(CommentOp.Unmark(it.threadId)) }
        pending = PendingComment(pageId, id, quote)
        activeId = id
        panel = "comments"
        return true
    }

    /** Commented text was tapped: show its thread (open threads only; a resolved one's text looks plain). */
    fun focus(threadId: String) {
        val t = threads.firstOrNull { it.id == threadId } ?: return
        if (t.resolved) return
        activeId = threadId
        panel = "comments"
    }

    /** Cancel the new comment: its anchor comes off the text. */
    fun cancelPending() {
        val p = pending ?: return
        pending = null
        if (activeId == p.threadId) activeId = null
        actions?.comments(CommentOp.Unmark(p.threadId))
    }

    /** Send the new comment (the thread is made with the anchor's id). */
    fun submitPending(body: String) {
        val p = pending ?: return
        val page = p.pageId ?: pageId ?: return
        if (body.isBlank()) return
        actions?.comments(CommentOp.Add(page, p.threadId, p.quote, body.trim()))
    }

    /** The calls, on the backend (blocking: AppViewModel runs this off the main thread). */
    fun run(backend: Backend, op: CommentOp): CommentResult? = when (op) {
        is CommentOp.Load -> CommentResult.Loaded(op.pageId, backend.pageComments(op.pageId))
        is CommentOp.Add -> CommentResult.Thread(backend.addCommentThread(op.pageId, op.threadId, op.quote, op.body))
        is CommentOp.Reply -> CommentResult.Thread(backend.replyToCommentThread(op.threadId, op.body))
        is CommentOp.Resolve -> CommentResult.Thread(backend.setCommentThreadResolved(op.threadId, op.resolved))
        is CommentOp.Edit -> CommentResult.Thread(backend.editComment(op.commentId, op.body))
        is CommentOp.Delete ->
            if (backend.deleteComment(op.commentId)) CommentResult.Removed(op.threadId) else CommentResult.Loaded(op.pageId, backend.pageComments(op.pageId))
        is CommentOp.DeleteThread -> {
            backend.deleteCommentThread(op.threadId)
            CommentResult.Removed(op.threadId)
        }
        is CommentOp.Unmark -> null
    }

    /** A call's answer, on the main thread. */
    fun apply(r: CommentResult?) {
        when (r) {
            null -> {}
            is CommentResult.Loaded -> if (r.pageId == pageId) {
                threads = r.threads
                loaded = true
            }
            is CommentResult.Thread -> {
                if (r.thread.pageId != pageId) return
                threads = upsert(threads, r.thread)
                if (pending?.threadId == r.thread.id) pending = null
                activeId = r.thread.id
            }
            is CommentResult.Removed -> {
                threads = threads.filter { it.id != r.threadId }
                if (activeId == r.threadId) activeId = null
            }
        }
    }

    /** What a failed call says. */
    fun failure(op: CommentOp): String = when (op) {
        is CommentOp.Load -> "Could not load the comments."
        is CommentOp.Add -> "Could not add the comment."
        is CommentOp.Reply -> "Could not send the reply."
        is CommentOp.Resolve -> if (op.resolved) "Could not resolve the thread." else "Could not reopen the thread."
        is CommentOp.Edit -> "Could not save the comment."
        is CommentOp.Delete, is CommentOp.DeleteThread -> "Could not delete the comment."
        is CommentOp.Unmark -> ""
    }

    /** [t] in place of the thread with its id, or added at the end (oldest first). */
    fun upsert(list: List<CommentThread>, t: CommentThread): List<CommentThread> =
        if (list.any { it.id == t.id }) list.map { if (it.id == t.id) t else it } else list + t

    /** For the tests. */
    internal fun resetForTests() {
        pageId = null
        threads = emptyList()
        loaded = false
        pending = null
        activeId = null
        showResolved = false
        panel = null
        actions = null
    }

    internal fun setPendingForTests(p: PendingComment?) {
        pending = p
    }
}
