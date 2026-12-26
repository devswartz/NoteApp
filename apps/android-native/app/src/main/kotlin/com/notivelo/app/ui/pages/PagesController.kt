package com.notivelo.app.ui.pages

import com.notivelo.app.data.AppState
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.SessionStore
import com.notivelo.app.data.TreeIndex
import com.notivelo.core.Tree
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The tree's writes: create, rename, delete, duplicate, move and copy. Each call runs off the main thread, then the tree is read again
 * ([applyTree] keeps the open notebook, section and page when they still exist) and the new thing is opened. A failure shows in the
 * dialog ([PagesState.error]) or, with none open, as a notice; a session that has ended calls [onSignedOut].
 */
class PagesController(
    private val backend: Backend,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val state: MutableStateFlow<AppState>,
    private val store: SessionStore,
    private val applyTree: (workspaceId: String, tree: Tree) -> Unit,
    private val openPage: (String) -> Unit,
    private val openSection: (String) -> Unit,
    private val onSignedOut: () -> Unit,
    private val handle: () -> com.notivelo.app.data.PageHandle?,
    onRestored: () -> Unit,
    private val useTemplate: (String) -> Unit = {},
    private val reloadPage: suspend (String) -> Unit = {},
    /** A notebook was made online (its id): the notebook Share dialog opens on it. */
    private val onNotebookCreated: (String) -> Unit = {},
    /** A notebook went to another workspace (its id, the workspace): the focus follows it and its tasks are read again. */
    private val onNotebookMoved: (String, String) -> Unit = { _, _ -> },
    /** Something came back from the Trash with its tasks: the task lists are read again. */
    private val onTasksChanged: () -> Unit = {},
) : PagesActions {
    private val calls = com.notivelo.app.ui.share.Calls(scope, io, onSignedOut)
    override val share: com.notivelo.app.ui.share.ShareActions = com.notivelo.app.ui.share.ShareController(backend, calls) { f -> pages(f) }
    override val history: com.notivelo.app.ui.share.HistoryActions = com.notivelo.app.ui.share.HistoryController(backend, calls, { f -> pages(f) }, handle, onRestored)

    private fun pages(f: (PagesState) -> PagesState) = state.update { it.copy(pages = f(it.pages)) }

    init {
        pages { it.copy(favourites = Favourites.parse(store.favourites)) }
        PrintPrefs.colour = store.printPageColour
    }

    override fun setPrintColour(on: Boolean) {
        PrintPrefs.colour = on
        store.printPageColour = on
    }

    override fun pageLink(pageId: String): String? {
        val s = state.value
        val ws = s.workspaceOfPage(pageId) ?: s.workspaceId ?: return null
        return pageLinkUrl(s.server, ws, pageId)
    }

    override fun linkCopied() = state.update { it.copy(notice = "Link copied") }

    override fun toggleFavourite(pageId: String) {
        val next = Favourites.toggle(state.value.pages.favourites, pageId)
        store.favourites = Favourites.write(next)
        pages { it.copy(favourites = next) }
    }

    override fun moveFavourite(pageId: String, targetId: String, after: Boolean) {
        val ids = state.value.pages.favourites
        val next = Favourites.move(ids, pageId, targetId, after)
        if (next == ids) return
        store.favourites = Favourites.write(next)
        pages { it.copy(favourites = next) }
    }

    override fun open(dialog: TreeDialog) = pages { it.cleared(dialog) }

    override fun close() = pages { if (it.busy) it else it.cleared() }

    private fun index(): TreeIndex? = state.value.tree?.let(::TreeIndex)

    /** Runs [call] (in [workspace], else the focused one), reads the tree again, then [done] with the answer; closes the dialog on success. */
    private fun <T> write(what: String, call: (workspaceId: String) -> T, workspace: String? = null, done: (T) -> Unit = {}) {
        val ws = workspace ?: state.value.workspaceId ?: return
        if (state.value.pages.busy) return
        pages { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                val answer = withContext(io) { call(ws) }
                val tree = try {
                    withContext(io) { backend.treeAfterWrite(ws) }
                } catch (e: BackendError.SignedOut) {
                    throw e
                } catch (e: BackendError) {
                    null
                }
                if (tree != null) applyTree(ws, tree)
                // Tree writes are queued (M7): what waits to be sent, and whether the core found the server unreachable.
                val (waiting, offline) = withContext(io) { try { backend.pendingChanges() to backend.isOffline() } catch (e: Exception) { 0 to false } }
                state.update { if (it.waiting == waiting && it.syncOffline == offline) it else it.copy(waiting = waiting, syncOffline = offline) }
                pages { it.cleared() }
                done(answer)
            } catch (e: BackendError.SignedOut) {
                pages { it.cleared() }
                onSignedOut()
            } catch (e: Exception) {
                val message = when (e) {
                    is BackendError.Offline -> "Can't reach the server. Check your connection."
                    is BackendError.Other -> e.message?.takeIf { it.isNotBlank() } ?: what
                    else -> what
                }
                pages { it.copy(busy = false, error = message) }
                if (state.value.pages.dialog == null) state.update { it.copy(notice = message) }
            }
        }
    }

    override fun create(kind: NodeKind, notebookId: String?, parentId: String?, name: String) {
        if (!TreeRules.nameOk(kind, name)) return
        val title = name.trim()
        when (kind) {
            NodeKind.Notebook -> {
                // New notebooks start private (only you); the Share dialog then opens to add people, Teams or everyone.
                val target = (state.value.pages.dialog as? TreeDialog.Create)?.workspaceId
                write("Could not create the notebook.", { ws -> backend.createNotebook(ws, title, null, "private") }, workspace = target) { nb ->
                    // Made offline: its "General" section arrives with the next sync (and it can't be shared until then).
                    if (nb.sectionId.isNotEmpty()) {
                        openSection(nb.sectionId)
                        onNotebookCreated(nb.id)
                    } else {
                        state.update { it.copy(notebookId = nb.id, sectionId = null, pageId = null) }
                    }
                }
            }
            NodeKind.Section -> {
                val nb = notebookId ?: return
                write("Could not create the section.", { backend.createSection(nb, title, parentId, null) }) { openSection(it) }
            }
            NodeKind.Page -> {
                val section = parentId ?: return
                write("Could not create the page.", { backend.createPage(section, title.ifEmpty { null }) }) { openPage(it) }
            }
        }
    }

    override fun newPage(sectionId: String) {
        write("Could not create the page.", { backend.createPage(sectionId, null) }) { openPage(it) }
    }

    override fun rename(kind: NodeKind, id: String, name: String) {
        if (!TreeRules.renameOk(kind, name)) return
        val title = name.trim()
        write(
            "Could not rename it.",
            {
                when (kind) {
                    NodeKind.Notebook -> backend.renameNotebook(id, title)
                    NodeKind.Section -> backend.renameSection(id, title)
                    NodeKind.Page -> backend.renamePage(id, title)
                }
            },
        )
    }

    override fun delete(kind: NodeKind, id: String, keptNotice: String?) {
        val name = index()?.let { TreeRules.nameOf(it, kind, id) } ?: "It"
        val s = state.value
        val trashKind = when (kind) {
            NodeKind.Notebook -> com.notivelo.core.TrashKind.NOTEBOOK
            NodeKind.Section -> com.notivelo.core.TrashKind.SECTION
            NodeKind.Page -> com.notivelo.core.TrashKind.PAGE
        }
        val home = when (kind) {
            NodeKind.Notebook -> s.workspaceOfNotebook(id)
            NodeKind.Section -> s.workspaceOfSection(id)
            NodeKind.Page -> s.workspaceOfPage(id)
        } ?: s.workspaceId
        // Sent at once when the server is reachable (then Undo restores it from the Trash, as the web's toast does); else queued.
        var inTrash = false
        write(
            "Could not delete it.",
            {
                inTrash = backend.deleteNow(trashKind, id, keptNotice != null)
                if (!inTrash) {
                    when (kind) {
                        NodeKind.Notebook -> backend.deleteNotebook(id)
                        NodeKind.Section -> backend.deleteSection(id)
                        NodeKind.Page -> backend.deletePage(id, keptNotice != null)
                    }
                }
            },
        ) {
            val text = keptNotice?.takeIf { kind == NodeKind.Page } ?: "$name moved to the Trash"
            val undo = if (inTrash && home != null) DeleteUndo(text, trashKind, id, home) else null
            state.update { it.copy(notice = text, pages = it.pages.copy(deleteUndo = undo)) }
            // Its tasks went to the Trash with it.
            if (inTrash) onTasksChanged()
        }
    }

    override fun askDelete(kind: NodeKind, id: String) {
        val open = if (kind == NodeKind.Page) TreeRules.openTasksOnPage(state.value.tasks, id) else 0
        if (TreeRules.deleteAsks(kind, open)) return open(TreeDialog.Delete(kind, id))
        if (state.value.pages.busy) return
        // The menu it was picked from closes.
        pages { it.cleared() }
        delete(kind, id)
    }

    override fun undoDelete() {
        val undo = state.value.pages.deleteUndo ?: return
        if (state.value.pages.busy) return
        state.update { it.copy(notice = null, pages = it.pages.copy(deleteUndo = null)) }
        var movedTo: String? = null
        write("Could not restore it.", { movedTo = backend.restoreFromTrash(undo.workspaceId, undo.kind, undo.id) }, undo.workspaceId) {
            state.update { it.copy(notice = TreeRules.restored(movedTo)) }
            onTasksChanged()
        }
    }

    override fun duplicate(kind: NodeKind, id: String) {
        when (kind) {
            NodeKind.Page -> write("Could not duplicate the page.", { backend.copyPage(id, null) }) { openPage(it) }
            NodeKind.Section -> write("Could not duplicate the section.", { backend.copySection(id, null) }) {
                openSection(it)
                state.update { s -> s.copy(notice = "Section duplicated") }   // the web's toast
            }
            NodeKind.Notebook -> {}
        }
    }

    override fun exportMarkdown(pageId: String) {
        val title = index()?.let { TreeRules.nameOf(it, NodeKind.Page, pageId) } ?: "Untitled"
        val tasks = TreeRules.taskLines(state.value.tasks, pageId)
        calls.run({ backend.pageMarkdown(pageId, title, tasks) }, onError = { m -> state.update { it.copy(notice = m) } }) { text ->
            pages { it.copy(dialog = null, export = ExportedText(TreeRules.fileName(title, "md"), text)) }
        }
    }

    override fun exportPdf(pageId: String) {
        val title = index()?.let { TreeRules.nameOf(it, NodeKind.Page, pageId) } ?: "Untitled"
        val tasks = TreeRules.taskLines(state.value.tasks, pageId)
        calls.run({ backend.pageMarkdown(pageId, title, tasks) }, onError = { m -> state.update { it.copy(notice = m) } }) { text ->
            pages { it.copy(dialog = null, export = ExportedText(TreeRules.fileName(title, "pdf"), text, pdf = true)) }
        }
    }

    override fun clearExport() = pages { it.copy(export = null) }

    override fun saveAsTemplate(pageId: String, name: String) {
        val title = name.trim()
        val h = handle() ?: return
        if (title.isEmpty() || title.length > 100) return
        write("Could not save the template.", { backend.saveTemplate(pageId, title, h.canvasTemplateJson()) }) {
            state.update { it.copy(notice = "Template saved") }
        }
    }

    override fun loadDefaults(sectionId: String) {
        val ws = state.value.workspaceId ?: return
        pages { it.copy(defaults = DefaultTemplates()) }
        calls.run({ backend.templates(ws) to backend.sectionDefaultTemplates(ws) }, onError = { m -> pages { it.copy(error = m) } }) { (templates, current) ->
            val own = current.firstOrNull { it.sectionId == sectionId }
            val choice = when {
                own == null -> "inherit"
                own.noDefaultTemplate -> "none"
                else -> own.defaultTemplateId ?: "inherit"
            }
            pages { it.copy(defaults = DefaultTemplates(true, templates.filter { t -> t.visibility != "private" }, choice)) }
        }
    }

    override fun setDefaultTemplate(sectionId: String, choice: String) {
        val value = when (choice) {
            "inherit" -> com.notivelo.core.DefaultTemplateChoice.Inherit
            "none" -> com.notivelo.core.DefaultTemplateChoice.NoDefault
            else -> com.notivelo.core.DefaultTemplateChoice.Template(choice)
        }
        write("Could not set the default template.", { backend.setSectionDefaultTemplate(sectionId, value) }) {
            state.update { it.copy(notice = "Default template set") }
        }
    }

    override fun setColor(kind: NodeKind, id: String, color: String) {
        write(
            "Could not change the colour.",
            {
                when (kind) {
                    NodeKind.Notebook -> backend.setNotebookColor(id, color)
                    NodeKind.Section -> backend.setSectionColor(id, color)
                    NodeKind.Page -> {}
                }
            },
        )
    }

    override fun setNotebookVisibility(notebookId: String, visibility: String) {
        write("Could not change who can see the notebook.", { backend.setNotebookVisibility(notebookId, visibility) }) { ended ->
            state.update { it.copy(notice = TreeRules.visibilityNotice(visibility == "private", ended)) }
        }
    }

    override fun lockPage(pageId: String) {
        write("Could not lock the page.", { backend.lockPage(pageId) }) {
            // A page that got locked leaves Recent (the web's forgetRecent).
            val recent = state.value.recentPages - pageId
            store.recentPages = Favourites.write(recent)
            state.update { it.copy(notice = "Page locked", recentPages = recent) }
        }
    }

    override fun removeLock(pageId: String, password: String) {
        if (password.isEmpty()) return
        write("Could not remove the lock.", { backend.removePageLock(pageId, password) }) { state.update { it.copy(notice = "Lock removed") } }
    }

    override fun unlockNotes(password: String) {
        if (password.isEmpty()) return
        write("Could not unlock.", { backend.unlockLockedNotes(password) }) { state.update { it.copy(notice = "Locked pages unlocked") } }
    }

    override fun movePage(id: String, sectionId: String) {
        write("Could not move the page.", { backend.movePage(id, sectionId, null) }) { state.update { it.copy(notice = "Page moved") } }
    }

    override fun togglePageSelect(pageId: String?) {
        if (state.value.pages.busy) return
        if (state.value.pages.selecting) return endPageSelection()
        // Only pages you can move are picked: a viewer's "Select pages" starts with nothing picked.
        val first = pageId?.takeIf { state.value.canEditPage(it) }
        pages { it.cleared().copy(selecting = true, selectedPages = listOfNotNull(first), pickAnchor = first) }
    }

    override fun pickPage(id: String) {
        if (!state.value.pages.selecting) return
        if (!state.value.canEditPage(id)) {
            state.update { it.copy(notice = it.viewOnlyNotice(id) ?: "You can only view this page.") }
            return
        }
        pages { it.copy(selectedPages = PageSelectRules.toggle(it.selectedPages, id), pickAnchor = id) }
    }

    override fun clickPages(id: String, range: Boolean, visible: List<String>) {
        val s = state.value
        if (s.pages.busy) return
        if (!s.canEditPage(id)) {
            state.update { it.copy(notice = it.viewOnlyNotice(id) ?: "You can only view this page.") }
            return
        }
        val cur = s.pages
        val anchor = if (range) cur.pickAnchor ?: s.pageId ?: id else id
        val next = if (range) PageSelectRules.range(cur.pickAnchor, id, s.pageId, visible) else PageSelectRules.clickToggle(cur.selectedPages, id, s.pageId)
        // Only pages you can move are picked.
        val ids = next.filter { s.canEditPage(it) }
        pages { (if (it.selecting) it else it.cleared()).copy(selecting = true, selectedPages = ids, pickAnchor = anchor) }
    }

    override fun endPageSelection() = pages { it.copy(selecting = false, selectedPages = emptyList(), pickAnchor = null, dialog = if (it.dialog is TreeDialog.MovePages && !it.busy) null else it.dialog) }

    override fun movePages(ids: List<String>, sectionId: String) {
        val index = index() ?: return
        // In list order, each to the end of the section: they keep their order there (as Apple; the core has no batch move).
        val moving = PageSelectRules.toMove(index, ids, sectionId).filter { state.value.canEditPage(it.id) }
        if (moving.isEmpty()) return close()
        write("Could not move the pages.", { for (page in moving) backend.movePage(page.id, sectionId, null) }) {
            endPageSelection()
            state.update { it.copy(notice = PageSelectRules.moved(moving.size)) }
        }
    }

    override fun moveSection(id: String, notebookId: String, parentSectionId: String?) {
        write("Could not move the section.", { backend.moveSection(id, notebookId, parentSectionId, null) }) { state.update { it.copy(notice = "Section moved") } }
    }

    override fun placePage(id: String, sectionId: String, index: Int?) {
        write("Could not move the page.", { backend.movePage(id, sectionId, index) }) { state.update { it.copy(notice = "Page moved") } }
    }

    override fun placePages(ids: List<String>, sectionId: String, index: Int?) {
        val tree = this.index() ?: return
        val section = tree.section(sectionId) ?: return
        val moving = PageSelectRules.ordered(tree, ids).map { it.id }.filter { state.value.canEditPage(it) }
        if (moving.isEmpty()) return
        // One page at a time (the core has no batch move), each at the place that keeps them together in list order.
        val steps = PagesDrop.steps(tree.pages(section).map { it.id }, moving, index)
        write("Could not move the pages.", { for ((id, at) in steps) backend.movePage(id, sectionId, at) }) {
            endPageSelection()
            state.update { it.copy(notice = PageSelectRules.moved(moving.size)) }
        }
    }

    override fun placeSection(id: String, notebookId: String, parentSectionId: String?, index: Int?) {
        write("Could not move the section.", { backend.moveSection(id, notebookId, parentSectionId, index) }) { state.update { it.copy(notice = "Section moved") } }
    }

    // No toast, as on the web: the list shows the new order.
    override fun placeNotebook(id: String, index: Int?) {
        write("Could not move the notebook.", { backend.moveNotebook(id, index) }, state.value.workspaceOfNotebook(id))
    }

    override fun copyPage(id: String, sectionId: String) {
        write("Could not copy the page.", { backend.copyPage(id, sectionId) }) { openPage(it) }
    }

    private fun moveFailure(e: Exception): String = when (e) {
        is BackendError.Offline -> "Can't reach the server. Check your connection."
        is BackendError.Other -> NotebookMoveRules.message(e.status, e.code, e.message)
        else -> "Could not move the notebook."
    }

    /** The dry run: what the move would do, for the confirm step. Nothing moves. */
    override fun planNotebookMove(notebookId: String, workspaceId: String) {
        if (state.value.pages.busy) return
        pages { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                val plan = withContext(io) { backend.moveNotebookToWorkspace(notebookId, workspaceId, true) }
                pages { if (it.dialog == TreeDialog.MoveNotebook(notebookId)) it.copy(busy = false, notebookMove = NotebookMovePlan(workspaceId, plan)) else it.copy(busy = false) }
            } catch (e: BackendError.SignedOut) {
                pages { it.cleared() }
                onSignedOut()
            } catch (e: Exception) {
                pages { it.copy(busy = false, error = moveFailure(e)) }
            }
        }
    }

    override fun backFromNotebookMove() = pages { if (it.busy) it else it.copy(notebookMove = null, error = null) }

    /** The move: both workspaces' trees are read again (the target first, so an open notebook stays open), then the app follows. */
    override fun moveNotebookToWorkspace(notebookId: String, workspaceId: String) {
        val s = state.value
        if (s.pages.busy) return
        val from = s.workspaceOfNotebook(notebookId)
        val name = s.tree?.notebooks?.firstOrNull { it.id == notebookId }?.name.orEmpty()
        val to = s.workspaceNamed(workspaceId)?.name.orEmpty()
        pages { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                val done = withContext(io) { backend.moveNotebookToWorkspace(notebookId, workspaceId, false) }
                val trees = withContext(io) {
                    listOfNotNull(workspaceId, from).distinct().mapNotNull { ws -> try { ws to backend.treeAfterWrite(ws) } catch (e: BackendError.SignedOut) { throw e } catch (e: BackendError) { null } }
                }
                for ((ws, tree) in trees) applyTree(ws, tree)
                pages { it.cleared() }
                onNotebookMoved(notebookId, workspaceId)
                state.update { it.copy(notice = NotebookMoveText.moved(name, to, done.removedAccess.size)) }
            } catch (e: BackendError.SignedOut) {
                pages { it.cleared() }
                onSignedOut()
            } catch (e: Exception) {
                pages { it.copy(busy = false, error = moveFailure(e)) }
            }
        }
    }

    override fun copySection(id: String, notebookId: String) {
        write("Could not copy the section.", { backend.copySection(id, notebookId) }) { openSection(it) }
    }

    override fun loadTemplateList() {
        val ws = state.value.workspaceId ?: return
        pages { it.copy(templateList = null) }
        calls.run({ backend.templates(ws) }, onError = { m -> pages { it.copy(error = m) } }) { list -> pages { it.copy(templateList = list) } }
    }

    /** A new page in the section, opened, then the template goes in once the page is live (the server copies the template's tasks to the page). */
    override fun newPageFromTemplate(sectionId: String, templateId: String) {
        write("Could not create the page.", { backend.createPage(sectionId, null) }) { id ->
            openPage(id)
            scope.launch {
                var tries = 0
                while (handle() == null && tries++ < 100) delay(100)
                if (handle() != null && state.value.pageId == id) useTemplate(templateId)
            }
        }
    }

    override fun clearPrint() = pages { it.copy(print = null) }

    /** A page's PDF printout pages for Print (blocking): each page's picture fetched and inlined, in canvas order. */
    private fun printoutsHtml(pageId: String): String {
        val list = runCatching { backend.pagePrintouts(pageId) }.getOrDefault(emptyList())
        if (list.isEmpty()) return ""
        val images = list.sortedWith(compareBy({ it.y }, { it.x }, { it.page })).map { p ->
            val label = if (p.pages > 1u) "${p.name} (${p.page} / ${p.pages})" else p.name
            val uri = runCatching { backend.downloadFile(p.src) }.getOrNull()?.let { d ->
                "data:${d.mime.ifEmpty { "image/png" }};base64," + android.util.Base64.encodeToString(d.bytes, android.util.Base64.NO_WRAP)
            }
            PagePrint.PrintoutImage(label, uri)
        }
        return PagePrint.printoutsHtml(images)
    }

    /** Print: a page, or every page of a section or notebook (a sheet each) or just their titles. The Markdown of each page is fetched first. */
    override fun printNode(kind: NodeKind, id: String, allPages: Boolean) {
        val idx = index() ?: return
        val name = TreeRules.nameOf(idx, kind, id) ?: return
        val tasks = state.value.tasks
        val entries = if (kind == NodeKind.Page) listOf(PrintEntry("", id, name)) else PagePrint.entries(idx, kind, id)
        if (kind != NodeKind.Page && !allPages) {
            pages { it.copy(print = PrintJob("Notivelo – $name", PagePrint.contentsHtml(name, entries))) }
            return
        }
        state.update { it.copy(notice = "Preparing the print…") }
        calls.run(
            { entries.map { e -> backend.pageMarkdown(e.pageId, e.title, TreeRules.taskLines(tasks, e.pageId)) to printoutsHtml(e.pageId) } },
            onError = { m -> state.update { it.copy(notice = m) } },
        ) { read ->
            val markdowns = read.map { it.first }
            val printouts = read.map { it.second }
            // "Print page colour" on: the open page's colour behind the print.
            val background = if (kind == NodeKind.Page && PrintPrefs.colour) {
                PagePrint.pageColourHex(state.value.page?.takeIf { it.pageId == id }?.info?.settings?.color)
            } else {
                null
            }
            val html = if (kind == NodeKind.Page) PagePrint.pageHtml(name, markdowns.firstOrNull().orEmpty(), printouts.firstOrNull().orEmpty(), background)
            else PagePrint.allPagesHtml(name, entries, markdowns, printouts)
            pages { it.copy(print = PrintJob("Notivelo – $name", html)) }
        }
    }

    override fun requestImport(pageId: String?, sectionId: String?) = pages { it.cleared().copy(importRequest = ImportRequest(pageId, sectionId)) }

    override fun clearImportRequest() = pages { it.copy(importRequest = null) }

    // Import PDF… (PdfImport.kt; Apple's PrintoutImport.swift) ------------------------------------------------------------------

    private fun say(text: String) = state.update { it.copy(notice = text) }

    override fun importPdf(sectionId: String?) {
        if (sectionId == null) return say("Create a notebook first")
        if (state.value.preview) return say("Import PDF isn’t available in the preview.")
        if (!state.value.canEditSection(sectionId)) return say("You can only view this workspace.")
        pages { it.cleared().copy(pdfRequest = sectionId) }
    }

    override fun clearPdfRequest() = pages { it.copy(pdfRequest = null) }

    /** Render the picked PDF, make a page for it titled after the file, open it, upload the original and the images, then put it on the page. */
    override fun importPdfFile(sectionId: String, file: com.notivelo.app.media.PickedFile, cacheDir: java.io.File) {
        if (!PdfImport.isPdf(file.name, file.bytes)) return say("This file could not be read as a PDF.")
        if (file.bytes.size > PdfImport.MAX_MB * 1024 * 1024) return say("“${file.name}” is larger than ${PdfImport.MAX_MB} MB")
        val ws = state.value.workspaceOfSection(sectionId) ?: state.value.workspaceId ?: return
        say("Reading ${file.name}…")
        scope.launch {
            val limit = try { com.notivelo.core.maxPrintoutPages().toInt() } catch (e: Throwable) { 50 }
            val rendered = withContext(kotlinx.coroutines.Dispatchers.Default) {
                PdfImport.render(file.name, file.bytes, limit, java.io.File(cacheDir, "pdf-import"))
            }
            val pagesOut = when (rendered) {
                is PdfImport.Rendered.Problem -> return@launch say(rendered.text)
                is PdfImport.Rendered.Pages -> rendered
            }
            val title = PdfImport.title(file.name)
            write("Could not create the page.", { backend.createPage(sectionId, title) }, workspace = ws) { pageId ->
                openPage(pageId)
                uploadPdf(file, pagesOut, ws, pageId)
            }
        }
    }

    private fun uploadPdf(file: com.notivelo.app.media.PickedFile, rendered: PdfImport.Rendered.Pages, ws: String, pageId: String) {
        val count = rendered.sheets.size
        say("Uploading ${file.name}…")
        scope.launch {
            try {
                val base = PdfImport.title(file.name)
                val original = withContext(io) { backend.uploadFile(ws, pageId, file.name, file.bytes) }
                val sheets = ArrayList<com.notivelo.core.PrintoutSheet>()
                rendered.sheets.forEachIndexed { i, s ->
                    val up = withContext(io) { backend.uploadFile(ws, pageId, "$base p${i + 1}.${s.ext}", s.data) }
                    sheets += com.notivelo.core.PrintoutSheet(up.url, s.pw, s.ph)
                    say("Uploading ${file.name}: page ${i + 1} of $count…")
                }
                // On the page once it is open and live (it was opened when it was made).
                var tries = 0
                while ((handle() == null || state.value.pageId != pageId || state.value.page?.info == null) && tries++ < 300) delay(100)
                val h = handle()
                if (h == null || state.value.pageId != pageId) return@launch say("Open “$base” again to insert ${file.name}.")
                withContext(io) { h.insertPrintout(original.url, file.name, sheets, 0.0) }
                reloadPage(pageId)
                val more = if (rendered.total > count) " (the first $count of ${rendered.total} pages)" else ""
                say("Inserted ${file.name} as a printout$more")
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError.Offline) {
                say("You're offline. Nothing was uploaded.")
            } catch (e: BackendError) {
                say(e.message?.takeIf { it.isNotBlank() } ?: "Could not upload the file.")
            } catch (e: Exception) {
                say("Could not upload the file.")
            }
        }
    }

    /** Markdown files as boxes: into the open page, or into a new page in the section (opened first). The first file's `# Title` names an untitled page. */
    override fun importMarkdown(request: ImportRequest, files: List<ImportFile>) {
        if (files.isEmpty()) return
        val existing = request.pageId
        if (existing != null) return runImport(existing, files)
        val section = request.sectionId ?: return
        write("Could not create the page.", { backend.createPage(section, null) }) { id ->
            openPage(id)
            scope.launch {
                var tries = 0
                while (handle() == null && tries++ < 100) delay(100)
                if (handle() != null && state.value.pageId == id) runImport(id, files)
            }
        }
    }

    private fun runImport(pageId: String, files: List<ImportFile>) {
        val h = handle()
        if (h == null || state.value.pageId != pageId) {
            state.update { it.copy(notice = "Open the page to import into it.") }
            return
        }
        val ws = state.value.workspaceId
        val untitled = state.value.tree?.pages?.firstOrNull { it.id == pageId }?.title.isNullOrEmpty()
        scope.launch {
            try {
                var title: String? = null
                withContext(io) {
                    files.forEachIndexed { i, f ->
                        val y = MarkdownImportRules.nextY(h.info().boxes.map { it.y })
                        h.importMarkdown(f.text, i == 0 && untitled, y)?.let { title = it }
                    }
                    title?.let { backend.renamePage(pageId, it) }
                }
                if (title != null && ws != null) {
                    val tree = withContext(io) { try { backend.treeAfterWrite(ws) } catch (e: BackendError) { null } }
                    if (tree != null) applyTree(ws, tree)
                }
                reloadPage(pageId)
                state.update { it.copy(notice = MarkdownImportRules.notice(files)) }
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: Exception) {
                state.update { it.copy(notice = "Could not import the file.") }
            }
        }
    }

    override fun renameTemplate(templateId: String, name: String) {
        val title = name.trim()
        if (title.isEmpty() || title.length > 100) return
        manage("Could not rename the template.", { backend.renameTemplate(templateId, title) }) { list ->
            list.map { if (it.id == templateId) it.copy(name = title) else it }
        }
    }

    override fun deleteTemplate(templateId: String) {
        manage("Could not delete the template.", { backend.deleteTemplate(templateId) }) { list -> list.filter { it.id != templateId } }
    }

    /** A template write that keeps the dialog open: the list is updated in place. */
    private fun manage(what: String, call: () -> Unit, change: (List<com.notivelo.core.TemplateInfo>) -> List<com.notivelo.core.TemplateInfo>) {
        if (state.value.pages.busy) return
        pages { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                withContext(io) { call() }
                pages { it.copy(busy = false, templateList = it.templateList?.let(change)) }
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: Exception) {
                val message = (e as? BackendError.Other)?.message?.takeIf { it.isNotBlank() } ?: if (e is BackendError.Offline) "Can't reach the server. Check your connection." else what
                pages { it.copy(busy = false, error = message) }
            }
        }
    }
}
