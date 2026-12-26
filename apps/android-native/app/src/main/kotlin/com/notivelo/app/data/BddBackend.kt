package com.notivelo.app.data

import com.notivelo.app.edit.CoreTextEngine
import com.notivelo.app.edit.TextEngine
import com.notivelo.core.AppNotification
import com.notivelo.core.AttrValue
import com.notivelo.core.BoxContent
import com.notivelo.core.ContentNode
import com.notivelo.core.EditorSession
import com.notivelo.core.NodeKind
import com.notivelo.core.Notebook
import com.notivelo.core.NotificationPage
import com.notivelo.core.PageBox
import com.notivelo.core.PageInfo
import com.notivelo.core.PageKind
import com.notivelo.core.PageMeta
import com.notivelo.core.PageSettings
import com.notivelo.core.Section
import com.notivelo.core.SignedIn
import com.notivelo.core.Task
import com.notivelo.core.TaskCallbacks
import com.notivelo.core.Tree
import com.notivelo.core.User
import com.notivelo.core.Workspace
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * The BDD source (debug builds only, `--es source bdd`, docs/testing/bdd.md section 6): features/fixtures/sample-data.json as an
 * offline account, no server. Like [OfflineBackend], every box is a REAL core [EditorSession] (its blocks pasted in as editor JSON
 * when the page is first opened), so typing, Enter, Backspace, task lines and images go through the engine; the page record around
 * the boxes (places, tasks, the tree, notifications) is kept here, in memory, for the life of the process (BddHooks keeps one per
 * `bdd_session`). What a box shows when it is not being edited is read back from its session (`pageContent`).
 */
class BddBackend(fixtureJson: String, private val files: (String) -> ByteArray?) : Backend {
    override fun placeHistory(): PlaceHistory = CorePlaceHistory()

    private val data = JSONObject(fixtureJson)
    private val user: User
    private val workspace: Workspace
    private val notebooks = ArrayList<Notebook>()
    private val sections = ArrayList<Section>()
    private val pages = ArrayList<PageMeta>()
    private val pageSpecs = HashMap<String, JSONObject>()
    private val tasks = LinkedHashMap<String, Task>()
    private val notifications = ArrayList<AppNotification>()
    private val livePages = HashMap<String, BddPage>()
    private val uploads = HashMap<String, ByteArray>()
    private val printouts = HashMap<String, Int>()
    private var made = 0

    init {
        val u = data.getJSONObject("user")
        user = User(id = u.getString("id"), email = u.getString("email"), name = u.getString("name"), color = "#6366f1", emailVerified = true)
        val w = data.getJSONObject("workspace")
        workspace = Workspace(id = w.getString("id"), name = w.getString("name"), role = "owner", createdAt = STAMP)
        val nbs = data.getJSONArray("notebooks")
        for (i in 0 until nbs.length()) {
            val nb = nbs.getJSONObject(i)
            notebooks += Notebook(id = nb.getString("id"), name = nb.getString("name"), color = "#6366f1", visibility = "shared", position = i.toDouble())
            val ss = nb.getJSONArray("sections")
            for (j in 0 until ss.length()) {
                val s = ss.getJSONObject(j)
                sections += Section(id = s.getString("id"), notebookId = nb.getString("id"), parentId = s.optString("parent").takeIf { it.isNotEmpty() }, name = s.getString("name"), color = SECTION_COLORS[j % SECTION_COLORS.size], position = j.toDouble())
                val ps = s.getJSONArray("pages")
                for (k in 0 until ps.length()) {
                    val pg = ps.getJSONObject(k)
                    pages += PageMeta(id = pg.getString("id"), sectionId = s.getString("id"), title = pg.getString("title"), icon = null, position = k.toDouble(), updatedAt = STAMP, locked = pg.optBoolean("locked"))
                    pageSpecs[pg.getString("id")] = pg
                }
            }
        }
        val ts = data.getJSONArray("tasks")
        for (i in 0 until ts.length()) {
            val t = ts.getJSONObject(i)
            tasks[t.getString("id")] = task(
                t.getString("id"), t.getString("title"), t.optBoolean("done"), t.optString("page").takeIf { !t.isNull("page") && it.isNotEmpty() },
                assignee = t.optString("assignee").ifEmpty { null }, assignedBy = t.optString("assignedBy").ifEmpty { null },
            )
        }
        val ns = data.getJSONArray("notifications")
        for (i in 0 until ns.length()) {
            val n = ns.getJSONObject(i)
            val read = n.optBoolean("read")
            val at = "2026-12-12T09:0$i:00Z"
            notifications += AppNotification(
                id = n.getString("id"), kind = n.getString("kind").let { if (it == "assignment") "assigned" else if (it == "reply") "comment" else it },
                workspaceId = workspace.id, actorId = n.optString("from").ifEmpty { null }, title = n.getString("text"), body = "", link = null,
                pageId = n.optString("page").ifEmpty { null }, taskId = n.optString("task").ifEmpty { null }, createdAt = at,
                readAt = if (read) at else null, isRead = read,
            )
        }
        // Newest first, as the server sends them.
        notifications.reverse()
    }

    private fun task(id: String, title: String, done: Boolean, pageId: String?, assignee: String? = null, assignedBy: String? = null) = Task(
        id = id, workspaceId = workspace.id, title = title, description = "", done = done, priority = 4.toUByte(),
        dueDate = null, dueTime = null, assigneeId = assignee ?: user.id, pageId = pageId, parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = if (done) STAMP else null, createdAt = STAMP, updatedAt = STAMP, locked = false,
        assignedBy = assignedBy,
    )

    // Account and tree ---------------------------------------------------------------------------------------------------

    override fun signIn(server: String, email: String, password: String) = SignedIn(user = user, refreshToken = TOKEN)
    override fun restore(server: String, refreshToken: String) = SignedIn(user = user, refreshToken = TOKEN)
    override fun profile(): User = user
    override fun refreshToken(): String? = TOKEN
    override fun cachedWorkspaces(): List<Workspace>? = null
    override fun workspaces(): List<Workspace> = listOf(workspace)
    override fun cachedTree(workspaceId: String): Tree? = null

    @Synchronized
    override fun tree(workspaceId: String): Tree = Tree(notebooks.toList(), sections.toList(), pages.toList())

    @Synchronized
    override fun tasks(workspaceId: String): List<Task> = tasks.values.toList()

    @Synchronized
    override fun setTaskDone(taskId: String, done: Boolean): Task {
        val t = tasks[taskId] ?: throw BackendError.Other("No such task.")
        val n = t.copy(done = done, completedAt = if (done) STAMP else null)
        tasks[taskId] = n
        return n
    }

    @Synchronized
    override fun renamePage(pageId: String, title: String) {
        val i = pages.indexOfFirst { it.id == pageId }
        if (i >= 0) pages[i] = pages[i].copy(title = title)
    }

    @Synchronized
    override fun createPage(sectionId: String, title: String?): String {
        val id = "p-new-${++made}"
        val pos = (pages.filter { it.sectionId == sectionId }.maxOfOrNull { it.position } ?: -1.0) + 1.0
        pages += PageMeta(id = id, sectionId = sectionId, title = title ?: "", icon = null, position = pos, updatedAt = STAMP, locked = false)
        pageSpecs[id] = JSONObject().put("id", id).put("boxes", JSONArray().put(JSONObject().put("id", "bx-$id").put("x", 48).put("y", 48).put("width", 520).put("blocks", JSONArray())))
        return id
    }

    override fun createLinkedPage(sectionId: String, title: String): String = createPage(sectionId, title)

    @Synchronized
    override fun uploadFile(workspaceId: String, pageId: String?, filename: String, data: ByteArray): Uploaded {
        val ext = filename.substringAfterLast('.', "bin").lowercase().filter { it in 'a'..'z' || it in '0'..'9' }.take(10).ifEmpty { "bin" }
        val url = "/uploads/" + "%032x".format(++made) + ".$ext"
        uploads[url] = data
        return Uploaded(url, filename, if (ext == "pdf") "application/pdf" else "image/$ext", data.size.toLong())
    }

    @Synchronized
    override fun downloadFile(url: String): Downloaded {
        val bytes = uploads[url] ?: throw BackendError.Other("No such file.")
        return Downloaded(bytes, if (url.endsWith(".pdf")) "application/pdf" else "image/" + url.substringAfterLast('.'))
    }

    @Synchronized
    override fun pagePrintouts(pageId: String): List<com.notivelo.core.PagePrintout> = emptyList()

    /** PDF printouts put on each page (`PageHandle.insertPrintout`, one per printed PDF page). The phone has no printout layer yet. */
    @Synchronized
    fun printoutCount(pageId: String): Int = printouts[pageId] ?: 0

    // Notifications ------------------------------------------------------------------------------------------------------

    @Synchronized
    override fun notifications(limit: UInt?, before: String?): NotificationPage =
        NotificationPage(if (before == null) notifications.toList() else emptyList(), notifications.count { !it.isRead }.toUInt(), null)

    @Synchronized
    override fun unreadNotificationCount(): Int = notifications.count { !it.isRead }

    @Synchronized
    override fun markNotificationRead(id: String) {
        val i = notifications.indexOfFirst { it.id == id }
        if (i >= 0 && !notifications[i].isRead) notifications[i] = notifications[i].copy(isRead = true, readAt = STAMP)
    }

    @Synchronized
    override fun markAllNotificationsRead() {
        for (i in notifications.indices) if (!notifications[i].isRead) notifications[i] = notifications[i].copy(isRead = true, readAt = STAMP)
    }

    @Synchronized
    override fun dismissNotification(id: String) {
        notifications.removeAll { it.id == id }
    }

    @Synchronized
    override fun clearReadNotifications() {
        notifications.removeAll { it.isRead }
    }

    // Pages --------------------------------------------------------------------------------------------------------------

    @Synchronized
    private fun page(pageId: String): BddPage? = livePages[pageId] ?: pageSpecs[pageId]?.let { spec -> BddPage(pageId, spec).also { livePages[pageId] = it } }

    /** The open page's model as the app draws it (the BDD readout reads counts from here). */
    fun liveInfo(pageId: String): PageInfo? = page(pageId)?.info()

    override fun cachedPage(pageId: String): PageInfo? = page(pageId)?.info()

    override fun openPage(pageId: String, events: PageEvents): PageHandle {
        val p = page(pageId) ?: throw BackendError.Other("No such page.")
        // As the core: "synced" from its own thread a moment after opening.
        thread(isDaemon = true) {
            events.onStatus(PageStatus.Synced)
            events.onChange(p.info())
        }
        return BddHandle(p)
    }

    override fun signOut() {}

    /** Tasks made, renamed and deleted from task lines in the boxes (the page's [TaskCallbacks]). */
    private inner class PageTasks(private val pageId: String) : TaskCallbacks {
        private val gone = HashMap<String, Task>()
        override fun newId(): String = synchronized(this@BddBackend) { "t-bdd-${++made}" }
        override fun create(id: String, title: String, done: Boolean) = synchronized(this@BddBackend) { tasks[id] = task(id, title, done, pageId) }
        override fun delete(id: String) = synchronized(this@BddBackend) { tasks.remove(id)?.let { gone[id] = it }; Unit }
        override fun restore(id: String): Boolean = synchronized(this@BddBackend) { gone.remove(id)?.let { tasks[id] = it; true } ?: false }
        override fun title(id: String): String? = synchronized(this@BddBackend) { tasks[id]?.title }
        override fun setTitle(id: String, title: String) = synchronized(this@BddBackend) { tasks[id]?.let { tasks[id] = it.copy(title = title) }; Unit }
    }

    /** The engine under the app's box view: closing it when editing ends would drop the box's text, so it stays open. */
    private class KeepOpen(val core: CoreTextEngine) : TextEngine by core {
        override fun close() {}
    }

    private inner class BddPage(val id: String, spec: JSONObject) {
        private val callbacks = PageTasks(id)
        val boxes = ArrayList<PageBox>()
        private val engines = LinkedHashMap<String, KeepOpen>()
        private var last: String? = null

        init {
            val bs = spec.optJSONArray("boxes") ?: JSONArray()
            for (i in 0 until bs.length()) {
                val b = bs.getJSONObject(i)
                val boxId = b.getString("id")
                boxes += PageBox(boxId, b.optDouble("x", 48.0), b.optDouble("y", 48.0), b.optDouble("width", 520.0), (i + 1).toDouble(), false)
                engines[boxId] = KeepOpen(CoreTextEngine(seeded(blocksJson(b.optJSONArray("blocks") ?: JSONArray()))))
            }
        }

        /** A session over a fresh document holding [blocks] (editor JSON), with no undo history. */
        private fun seeded(blocks: JSONArray): EditorSession {
            val first = EditorSession.open(EMPTY_UPDATE, "default", callbacks)
            if (blocks.length() == 0) return first
            first.pasteFragmentJson(blocks.toString())
            val update = first.encodeUpdateSince(EMPTY_STATE)
            first.close()
            return EditorSession.open(update, "default", callbacks)
        }

        /** sample-data.json blocks as editor JSON (`repeat` expanded, images as stored uploads). */
        private fun blocksJson(src: JSONArray): JSONArray {
            val out = JSONArray()
            fun add(b: JSONObject, n: Int?) {
                when (b.getString("type")) {
                    "paragraph" -> {
                        val text = b.optString("text").let { if (n != null) it.replace("{n}", n.toString()) else it }
                        val para = JSONObject().put("type", "paragraph")
                        if (text.isNotEmpty()) para.put("content", JSONArray().put(JSONObject().put("type", "text").put("text", text)))
                        out.put(para)
                    }
                    "task" -> out.put(JSONObject().put("type", "taskRef").put("attrs", JSONObject().put("taskId", b.getString("task"))))
                    "image" -> {
                        val name = b.getString("file")
                        val bytes = files(name) ?: ByteArray(0)
                        val url = uploadFile(workspace.id, id, name, bytes).url
                        val (w, h) = pngSize(bytes) ?: (160 to 90)
                        val width = b.optDouble("width", w.toDouble())
                        out.put(JSONObject().put("type", "image").put("attrs", JSONObject().put("src", url).put("alt", "").put("width", width).put("height", width * h / w)))
                    }
                    "repeat" -> {
                        val count = b.getInt("count")
                        for (i in 1..count) add(b.getJSONObject("block"), i)
                    }
                }
            }
            for (i in 0 until src.length()) add(src.getJSONObject(i), null)
            return out
        }

        @Synchronized
        fun engine(boxId: String): KeepOpen = engines.getOrPut(boxId) { KeepOpen(CoreTextEngine(EditorSession.open(EMPTY_UPDATE, "default", callbacks))) }.also { last = boxId }

        @Synchronized
        fun info(): PageInfo {
            val content = boxes.map { b ->
                val nodes = engines[b.id]?.let { e ->
                    try {
                        com.notivelo.core.pageContent(e.core.session.encodeUpdateSince(EMPTY_STATE)).firstOrNull()?.nodes
                    } catch (x: Exception) {
                        null
                    }
                }.orEmpty()
                BoxContent(b.id, nodes)
            }
            val taskIds = content.flatMap { c -> c.nodes.flatMap(::taskIdsIn) }.distinct().sorted()
            return PageInfo(
                kind = PageKind.CANVAS, formatVersion = 2u, newerFormat = false, settings = PageSettings(color = "none", rules = "none"),
                boxes = boxes.toList(), headings = emptyList(), text = content.joinToString("\n") { c -> c.nodes.joinToString("\n", transform = ::textOf) },
                taskIds = taskIds, mentionIds = emptyList(), hasInk = false, content = content,
            )
        }

        @Synchronized
        fun create(x: Double, y: Double, w: Double, z: Double): String {
            val boxId = "bx-${id}-${++made}"
            boxes += PageBox(boxId, x, y, w, z, false)
            return boxId
        }

        @Synchronized
        fun update(boxId: String, f: (PageBox) -> PageBox) {
            val i = boxes.indexOfFirst { it.id == boxId }
            if (i >= 0) boxes[i] = f(boxes[i])
        }

        @Synchronized
        fun delete(boxId: String) {
            if (boxes.size <= 1) return
            boxes.removeAll { it.id == boxId }
            engines.remove(boxId)?.core?.close()
        }

        @Synchronized
        fun lastEngine(): KeepOpen? = last?.let { engines[it] }
    }

    private inner class BddHandle(private val page: BddPage) : PageHandle {
        override fun info(): PageInfo = page.info()
        override fun ink(): List<InkShape> = emptyList()
        override fun openEditor(boxId: String, workspaceId: String): TextEngine = page.engine(boxId)
        override fun createBox(x: Double, y: Double, w: Double, z: Double): String = page.create(x, y, w, z)
        override fun moveBox(id: String, x: Double, y: Double) = page.update(id) { it.copy(x = x, y = y) }
        override fun resizeBox(id: String, w: Double) = page.update(id) { it.copy(w = w) }
        override fun deleteEmptyBox(id: String) = page.delete(id)
        override fun insertPrintout(file: String, name: String, sheets: List<com.notivelo.core.PrintoutSheet>, below: Double) {
            synchronized(this@BddBackend) { printouts[page.id] = (printouts[page.id] ?: 0) + sheets.size }
        }
        override fun undo(): Boolean = page.lastEngine()?.undo() ?: false
        override fun redo(): Boolean = page.lastEngine()?.redo() ?: false
        override fun canUndo(): Boolean = page.lastEngine()?.render()?.canUndo ?: false
        override fun canRedo(): Boolean = page.lastEngine()?.render()?.canRedo ?: false
        override fun close() {}
    }

    companion object {
        const val TOKEN = "bdd-token"
        const val WELCOME = "p-welcome"
        private const val STAMP = "2026-12-12T09:00:00Z"
        private val EMPTY_UPDATE = byteArrayOf(0, 0)
        private val EMPTY_STATE = byteArrayOf(0)
        private val SECTION_COLORS = listOf("#ec4899", "#22c55e", "#3b82f6", "#f59e0b")

        fun taskIdsIn(n: ContentNode): List<String> {
            val own = if (n.kind == NodeKind.TaskRef) listOfNotNull((n.attrs.firstOrNull { it.name == "taskId" }?.value as? AttrValue.Text)?.value) else emptyList()
            return own + n.children.flatMap(::taskIdsIn)
        }

        fun textOf(n: ContentNode): String = if (n.kind == NodeKind.Text) n.runs.joinToString("") { it.text } else n.children.joinToString("") { textOf(it) }

        /** Width and height of a PNG (its IHDR), or null. */
        fun pngSize(b: ByteArray): Pair<Int, Int>? {
            if (b.size < 24 || b[1] != 'P'.code.toByte() || b[2] != 'N'.code.toByte()) return null
            fun int(at: Int) = ((b[at].toInt() and 0xff) shl 24) or ((b[at + 1].toInt() and 0xff) shl 16) or ((b[at + 2].toInt() and 0xff) shl 8) or (b[at + 3].toInt() and 0xff)
            return int(16) to int(20)
        }
    }
}
