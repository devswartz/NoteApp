package com.notivelo.app

import com.notivelo.app.data.WsPlace
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.InkShape
import com.notivelo.app.data.PageEvents
import com.notivelo.app.data.PageHandle
import com.notivelo.app.data.SessionStore
import com.notivelo.app.data.Unsent
import com.notivelo.core.Notebook
import com.notivelo.core.PageMeta
import com.notivelo.core.Section
import com.notivelo.core.SignedIn
import com.notivelo.core.Task
import com.notivelo.core.TaskChanges
import com.notivelo.core.TaskDetail
import com.notivelo.core.TaskRecurrence
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam
import com.notivelo.app.data.toTask
import com.notivelo.app.data.with
import com.notivelo.core.Tree
import com.notivelo.core.User
import com.notivelo.core.Workspace

val demoUser = User(id = "u1", email = "demo@example.com", name = "Demo User", color = "#f59e0b", emailVerified = true)

fun workspace(id: String, name: String = id) = Workspace(id = id, name = name, role = "owner", createdAt = "2026-11-21T00:00:00Z")

fun notebook(id: String, name: String = id, position: Double = 0.0) =
    Notebook(id = id, name = name, color = "#6366f1", visibility = "shared", position = position)

fun section(id: String, notebook: String, name: String = id, position: Double = 0.0, parent: String? = null) =
    Section(id = id, notebookId = notebook, parentId = parent, name = name, color = "#ec4899", position = position)

fun page(id: String, section: String, title: String = id, position: Double = 0.0, updatedAt: String = "2026-11-21T10:00:00Z") =
    PageMeta(id = id, sectionId = section, title = title, icon = null, position = position, updatedAt = updatedAt, locked = false)

class MemoryStore(
    override var server: String = "https://example.test",
    override var refreshToken: String? = null,
    override var workspaceId: String? = null,
    override var theme: String? = null,
) : SessionStore {
    override var accent: String? = null
    override var dismissedUpdate: String? = null
    override var unlockDevice: String? = null
    override var navMemory: String? = null
    override var wsMemory: String? = null
    override var notebookOpen: String? = null
    override var pendingInvite: String? = null
    override var favourites: String? = null
    override var recentPages: String? = null
}

/** A [Backend] that answers from maps, or throws what a test sets. */
/**
 * A stand-in for the core's NavHistory (nav_history.rs, whose own rules are tested in the core): the JVM tests cannot load the
 * core. Same contract: the same place again adds nothing, a new place drops what was ahead, gone places are skipped but kept.
 */
class FakePlaceHistory : com.notivelo.app.data.PlaceHistory {
    private val list = mutableListOf<com.notivelo.core.NavPlace>()
    private var at = 0

    private fun same(a: com.notivelo.core.NavPlace, b: com.notivelo.core.NavPlace) = a.kind == b.kind && a.id == b.id

    private fun target(back: Boolean, current: com.notivelo.core.NavPlace?, gone: List<com.notivelo.core.NavPlace>): Int? {
        if (list.isEmpty()) return null
        val usable = { i: Int -> gone.none { same(it, list[i]) } && (current == null || !same(current, list[i])) }
        return if (back) ((if (current == null) at else at - 1) downTo 0).firstOrNull(usable) else (at + 1 until list.size).firstOrNull(usable)
    }

    override fun visit(place: com.notivelo.core.NavPlace) {
        if (list.isNotEmpty()) {
            if (same(list[at], place)) {
                if (place.notebook != null) list[at] = place
                return
            }
            while (list.size > at + 1) list.removeAt(list.size - 1)
        }
        list += place
        at = list.size - 1
    }

    override fun places(): List<com.notivelo.core.NavPlace> = list.toList()
    override fun canGo(back: Boolean, current: com.notivelo.core.NavPlace?, gone: List<com.notivelo.core.NavPlace>) = target(back, current, gone) != null
    override fun go(back: Boolean, current: com.notivelo.core.NavPlace?, gone: List<com.notivelo.core.NavPlace>): com.notivelo.core.NavPlace? {
        val to = target(back, current, gone) ?: return null
        at = to
        return list[to]
    }

    override fun clear() {
        list.clear()
        at = 0
    }
}

class FakeBackend : Backend {
    override fun placeHistory(): com.notivelo.app.data.PlaceHistory = FakePlaceHistory()

    var token = "rt-1"
    var failSignIn: BackendError? = null
    var failRestore: BackendError? = null
    var failWorkspaces: BackendError? = null
    var failTree: BackendError? = null
    var workspaces = listOf(workspace("w1", "First"), workspace("w2", "Second"))
    var trees = mapOf<String, Tree>()
    var tasks = listOf<Task>()
    var cachedTrees = mapOf<String, Tree>()
    var cachedWorkspaces: List<Workspace>? = null
    val calls = mutableListOf<String>()
    var signedOut = false

    // A stand-in for the core's ws_memory (its own rules are tested in the core): "user|workspace=kind:id" lines.
    private fun places(json: String) = json.lines().filter { '=' in it }.associate { it.substringBefore('=') to it.substringAfter('=') }

    override fun rememberPlace(json: String, user: String?, workspaceId: String, place: WsPlace, notebookId: String?, sectionId: String?): String? {
        val kind = when (place) { is WsPlace.Page -> "page"; is WsPlace.Section -> "section"; is WsPlace.Notebook -> "notebook" }
        val now = places(json)
        val next = now + ("$user|$workspaceId" to "$kind:${place.id}")
        return if (next == now) null else next.entries.joinToString("\n") { "${it.key}=${it.value}" }
    }

    override fun keptPlace(json: String, user: String?, workspaceId: String, tree: Tree): WsPlace? {
        val kept = places(json)["$user|$workspaceId"] ?: return null
        val id = kept.substringAfter(':')
        return when (kept.substringBefore(':')) {
            "page" -> WsPlace.Page(id).takeIf { tree.pages.any { p -> p.id == id } }
            "section" -> WsPlace.Section(id).takeIf { tree.sections.any { x -> x.id == id } }
            else -> WsPlace.Notebook(id).takeIf { tree.notebooks.any { n -> n.id == id } }
        }
    }

    override fun signIn(server: String, email: String, password: String): SignedIn {
        calls += "signIn:$server:$email"
        failSignIn?.let { throw it }
        return SignedIn(user = demoUser, refreshToken = token)
    }

    override fun restore(server: String, refreshToken: String): SignedIn {
        calls += "restore:$refreshToken"
        failRestore?.let { throw it }
        token = "rt-rotated"
        return SignedIn(user = demoUser, refreshToken = token)
    }

    override fun refreshToken(): String? = token

    override fun cachedWorkspaces(): List<Workspace>? = cachedWorkspaces

    override fun workspaces(): List<Workspace> {
        calls += "workspaces"
        failWorkspaces?.let { throw it }
        return workspaces
    }

    override fun cachedTree(workspaceId: String): Tree? = cachedTrees[workspaceId]

    override fun tree(workspaceId: String): Tree {
        calls += "tree:$workspaceId"
        failTree?.let { throw it }
        return trees[workspaceId] ?: Tree(emptyList(), emptyList(), emptyList())
    }

    override fun tasks(workspaceId: String): List<Task> = tasks

    // Page title and icon (b3 editor): the server keeps what it is given.
    val pageMetaCalls = mutableListOf<String>()
    var failPageMeta: BackendError? = null

    private fun changePage(pageId: String, change: (com.notivelo.core.PageMeta) -> com.notivelo.core.PageMeta) {
        trees = trees.mapValues { (_, t) -> t.copy(pages = t.pages.map { if (it.id == pageId) change(it) else it }) }
    }

    override fun renamePage(pageId: String, title: String) {
        pageMetaCalls += "rename $pageId $title"
        failPageMeta?.let { throw it }
        changePage(pageId) { it.copy(title = title) }
    }

    var templates = listOf<com.notivelo.core.TemplateInfo>()
    var backlinks = listOf<com.notivelo.core.BacklinkInfo>()

    override fun backlinks(pageId: String): List<com.notivelo.core.BacklinkInfo> = backlinks

    override fun templates(workspaceId: String): List<com.notivelo.core.TemplateInfo> = templates

    override fun useTemplate(templateId: String, pageId: String): com.notivelo.core.TemplateContent {
        pageMetaCalls += "use $templateId $pageId"
        return com.notivelo.core.TemplateContent("Weekly {date}", "🗓️", "canvas", "{\"type\":\"doc\",\"content\":[]}", emptyList(), templateId)
    }

    override fun setPageIcon(pageId: String, icon: String?) {
        pageMetaCalls += "icon $pageId $icon"
        failPageMeta?.let { throw it }
        changePage(pageId) { it.copy(icon = icon) }
    }

    var failSetDone: BackendError? = null
    val doneCalls = mutableListOf<Pair<String, Boolean>>()

    override fun setTaskDone(taskId: String, done: Boolean): Task {
        doneCalls += taskId to done
        failSetDone?.let { throw it }
        return tasks.first { it.id == taskId }.copy(done = done, completedAt = if (done) "2026-11-21T12:00:00Z" else null)
    }

    var details = listOf<TaskDetail>()
    var teams = listOf<TaskTeam>()
    var tags = listOf<TaskTag>()
    var failUpdate: BackendError? = null
    var failDelete: BackendError? = null
    val updates = mutableListOf<Pair<String, TaskChanges>>()
    val deleted = mutableListOf<String>()
    val quickAdds = mutableListOf<String>()
    val subtasks = mutableListOf<String>()

    override fun taskDetails(workspaceId: String): List<TaskDetail> = details
    var savedViews = listOf<com.notivelo.core.SavedViewInfo>()
    override fun savedViews(workspaceIds: List<String>) = savedViews
    val savedQueries = mutableListOf<String>()
    override fun createSavedView(
        name: String, queryJson: String, workspaceIds: List<String>,
        presentation: com.notivelo.core.SavedViewPresentation, calendarMode: com.notivelo.core.SavedViewCalendarMode?,
    ): com.notivelo.core.SavedViewInfo {
        savedQueries += queryJson
        return savedView("new-${savedQueries.size}", queryJson)
    }
    override fun updateSavedView(id: String, changes: com.notivelo.core.SavedViewChanges): com.notivelo.core.SavedViewInfo {
        savedQueries += changes.queryJson!!
        return savedView(id, changes.queryJson!!)
    }
    override fun teams(workspaceId: String): List<TaskTeam> = teams
    override fun tags(workspaceId: String): List<TaskTag> = tags
    override fun firstOccurrence(rule: TaskRecurrence, from: String): String = "first:$from"

    override fun updateTask(taskId: String, changes: TaskChanges): TaskDetail {
        updates += taskId to changes
        failUpdate?.let { throw it }
        val d = details.firstOrNull { it.id == taskId } ?: detailOf(tasks.first { it.id == taskId })
        return d.with(changes)
    }

    override fun deleteTask(taskId: String) {
        deleted += taskId
        failDelete?.let { throw it }
    }

    /** A new task is in the lists from then on, with its full record (made by the signed-in user). */
    private fun keep(t: Task) {
        tasks = tasks + t
        details = details + com.notivelo.app.tasks.TaskFixtures.detail(t, createdBy = "u1")
    }

    override fun quickAdd(workspaceId: String, text: String, today: String, meId: String, dueDate: String?, pageId: String?): Task {
        quickAdds += "$text|$today|$dueDate"
        return tasks.firstOrNull()?.copy(id = "new-${quickAdds.size}", title = text, dueDate = dueDate)?.also(::keep) ?: error("no task to copy")
    }

    val subtaskAssignees = mutableListOf<String?>()

    override fun createSubtask(workspaceId: String, parentId: String, pageId: String?, text: String, today: String, meId: String, parentAssigneeId: String?): Task {
        subtasks += "$parentId|$text"
        subtaskAssignees += parentAssigneeId
        return tasks.first().copy(id = "sub-${subtasks.size}", title = text, parentId = parentId, assigneeId = parentAssigneeId).also(::keep)
    }

    val openedPages = mutableListOf<String>()
    val closedPages = mutableListOf<String>()
    val openedBoxes = mutableListOf<String>()
    val engines = mutableListOf<com.notivelo.app.edit.FakeTextEngine>()
    var editorText = "hi"

    /** What the open page was asked to do, in order ("create 10,20", "move b1 5,6", "resize b1 200", "delete b1", "undo", "redo"). */
    val pageCalls = mutableListOf<String>()
    var canUndo = false
    var canRedo = false
    var failBox: BackendError? = null

    var uploaded = com.notivelo.app.data.Uploaded("/uploads/abc.png", "pic.png", "image/png", 4)
    var failUpload: BackendError? = null
    var download = com.notivelo.app.data.Downloaded(byteArrayOf(1, 2, 3), "application/pdf")
    val uploads = mutableListOf<String>()
    val downloads = mutableListOf<String>()

    override fun uploadFile(workspaceId: String, pageId: String?, filename: String, data: ByteArray): com.notivelo.app.data.Uploaded {
        uploads += "$workspaceId|$pageId|$filename|${data.size}"
        failUpload?.let { throw it }
        return uploaded
    }

    override fun downloadFile(url: String): com.notivelo.app.data.Downloaded {
        downloads += url
        return download
    }

    override fun cachedPage(pageId: String): com.notivelo.core.PageInfo? = null

    override fun openPage(pageId: String, events: PageEvents): PageHandle {
        openedPages += pageId
        return object : PageHandle {
            override fun info(): com.notivelo.core.PageInfo = error("no page content in the fake")
            override fun ink(): List<InkShape> = emptyList()
            override fun openEditor(boxId: String, workspaceId: String): com.notivelo.app.edit.TextEngine {
                openedBoxes += "$boxId@$workspaceId"
                return com.notivelo.app.edit.FakeTextEngine(editorText).also { engines += it }
            }

            override fun createBox(x: Double, y: Double, w: Double, z: Double): String {
                failBox?.let { throw it }
                pageCalls += "create ${x.toInt()},${y.toInt()} w=${w.toInt()} z=${z.toInt()}"
                return "nb"
            }

            override fun moveBox(id: String, x: Double, y: Double) {
                failBox?.let { throw it }
                pageCalls += "move $id ${x.toInt()},${y.toInt()}"
            }

            override fun resizeBox(id: String, w: Double) {
                pageCalls += "resize $id ${w.toInt()}"
            }

            override fun deleteEmptyBox(id: String) {
                pageCalls += "delete $id"
            }

            override fun boxesJson(ids: List<String>): String {
                failBox?.let { throw it }
                pageCalls += "clip ${ids.joinToString(",")}"
                return "{\"boxes\":[${ids.joinToString(",") { "\"$it\"" }}]}"
            }

            override fun pasteBoxes(json: String, x: Double?, y: Double?): List<String> {
                failBox?.let { throw it }
                pageCalls += "paste $json at ${x?.toInt()},${y?.toInt()}"
                return listOf("p1")
            }

            override fun duplicateBoxes(ids: List<String>): List<String> {
                pageCalls += "duplicate ${ids.joinToString(",")}"
                return ids.map { "$it-copy" }
            }

            override fun deleteBoxWithContent(id: String) {
                pageCalls += "remove $id"
            }

            override fun setPageSettings(color: String?, rules: String?) {
                pageCalls += "settings $color $rules"
            }

            override fun insertTemplateContent(json: String, kind: String, date: String, time: String): List<String> {
                pageCalls += "template $kind ${json.length > 20}"
                return listOf("t1")
            }

            override fun addInkStroke(tool: Int, color: Long, width: Float, pressure: Boolean, samples: DoubleArray) {
                failBox?.let { throw it }
                pageCalls += "stroke tool=$tool color=${java.lang.Long.toHexString(color)} w=$width pressure=$pressure n=${samples.size / 6}"
            }

            override fun eraseInk(track: FloatArray, radius: Float, partial: Boolean) {
                pageCalls += "erase n=${track.size / 2} r=$radius partial=$partial"
            }

            override fun inkLasso(polygon: FloatArray): com.notivelo.app.ink.InkPick {
                pageCalls += "lasso n=${polygon.size / 2}"
                return com.notivelo.app.ink.InkPick(listOf("s1"), com.notivelo.app.ink.InkFrame(0f, 0f, 10f, 10f))
            }

            override fun inkTap(x: Float, y: Float, radius: Float): com.notivelo.app.ink.InkPick {
                pageCalls += "tap ${x.toInt()},${y.toInt()}"
                return com.notivelo.app.ink.InkPick.None
            }

            override fun inkApply(ids: List<String>, op: com.notivelo.app.ink.InkOp): com.notivelo.app.ink.InkPick {
                failBox?.let { throw it }
                pageCalls += "ink ${op::class.simpleName} ${ids.joinToString(",")}"
                return if (op is com.notivelo.app.ink.InkOp.Delete) com.notivelo.app.ink.InkPick.None else com.notivelo.app.ink.InkPick(listOf("s2"), com.notivelo.app.ink.InkFrame(5f, 6f, 15f, 16f))
            }

            override fun undo(): Boolean {
                pageCalls += "undo"
                return true
            }

            override fun redo(): Boolean {
                pageCalls += "redo"
                return true
            }

            override fun canUndo(): Boolean = this@FakeBackend.canUndo
            override fun canRedo(): Boolean = this@FakeBackend.canRedo
            override fun close() {
                closedPages += pageId
            }
        }
    }

    override fun signOut() {
        signedOut = true
    }

    var failProfile: BackendError? = null
    val profileCalls = mutableListOf<Pair<String?, String?>>()

    override fun updateProfile(name: String?, color: String?): User {
        profileCalls += name to color
        failProfile?.let { throw it }
        return demoUser.copy(name = name ?: demoUser.name, color = color ?: demoUser.color)
    }

    // Local-first sync (M7): what each sync answers, in order (the last one repeats), and the core's offline state.
    var syncResults = mutableListOf(com.notivelo.app.data.SyncResult())
    val syncs = mutableListOf<String>()
    var pending = 0
    var offline = false
    val localNodes = mutableSetOf<String>()
    val flushed = mutableListOf<String>()
    var onRemapped: ((Map<String, String>) -> Unit)? = null

    override fun syncWorkspace(workspaceId: String): com.notivelo.app.data.SyncResult {
        syncs += "sync:$workspaceId"
        return if (syncResults.size > 1) syncResults.removeAt(0) else syncResults.first()
    }

    override fun resyncWorkspace(workspaceId: String): com.notivelo.app.data.SyncResult {
        syncs += "resync:$workspaceId"
        return if (syncResults.size > 1) syncResults.removeAt(0) else syncResults.first()
    }

    override fun pendingChanges(): Int = pending
    /** What is left after signing out tried to send it; null: nothing could be sent. */
    var leftAfterSync: Int? = null
    /** Some of what is left are edits on a locked page (they can't be kept). */
    var lockedLeft = false
    override fun prepareSignOut(): Unsent = Unsent(leftAfterSync ?: pending, lockedLeft)
    override fun isOffline(): Boolean = offline
    override fun isLocalNode(nodeId: String): Boolean = nodeId in localNodes
    override fun flushPageEdits(pageId: String): Boolean {
        flushed += pageId
        return true
    }

    override fun setSyncListener(onRemapped: (Map<String, String>) -> Unit, onOffline: (Boolean) -> Unit) {
        this.onRemapped = onRemapped
    }
}

fun detailOf(t: Task, team: String? = null, recurrence: TaskRecurrence? = null) = TaskDetail(
    id = t.id, workspaceId = t.workspaceId, title = t.title, description = t.description, done = t.done, priority = t.priority,
    dueDate = t.dueDate, dueTime = t.dueTime, recurrence = recurrence, reminderAt = null, assigneeId = t.assigneeId, assignedBy = null,
    createdBy = "u1", completedBy = null, pageId = t.pageId, parentId = t.parentId, teamId = team, tagIds = t.tagIds,
    checklistDone = t.checklistDone, checklistTotal = t.checklistTotal, completedAt = t.completedAt, createdAt = t.createdAt,
    updatedAt = t.updatedAt, locked = t.locked,
)

/** A personal saved view of every workspace, shown as a list. */
fun savedView(id: String, query: String) = com.notivelo.core.SavedViewInfo(
    id = id, ownerId = "u1", sharedWorkspaceId = null, allWorkspaces = true, workspaceIds = emptyList(), scopeGone = false,
    presentation = com.notivelo.core.SavedViewPresentation.LIST, calendarMode = null, name = id, queryJson = query, position = 0.0,
    createdAt = "", updatedAt = "", canEdit = true,
)
