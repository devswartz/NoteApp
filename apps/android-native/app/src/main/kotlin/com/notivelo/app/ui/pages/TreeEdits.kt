package com.notivelo.app.ui.pages

import androidx.compose.runtime.Immutable
import com.notivelo.app.data.TreeIndex
import com.notivelo.core.Notebook
import com.notivelo.core.PageMeta
import com.notivelo.core.Section

/** What a tree row stands for. */
enum class NodeKind { Notebook, Section, Page }

/** The tree dialogs and menus (one open at a time; [PagesState.dialog]). */
sealed interface TreeDialog {
    /** A row's options menu (the web's "Notebook options" / "Section options" / "Page options"). */
    data class Menu(val kind: NodeKind, val id: String) : TreeDialog

    /**
     * Name a new notebook, section (in [notebookId], under [parentId] or at the top) or, with [kind] Page, a page in section [parentId].
     * A new notebook goes into [workspaceId] (none: the focused workspace).
     */
    data class Create(val kind: NodeKind, val notebookId: String?, val parentId: String?, val workspaceId: String? = null) : TreeDialog

    data class Rename(val kind: NodeKind, val id: String) : TreeDialog

    data class Delete(val kind: NodeKind, val id: String) : TreeDialog

    /** The Move / Copy picker for a page or a section ([copy] picks the Copy tab). */
    data class Move(val kind: NodeKind, val id: String, val copy: Boolean) : TreeDialog

    /** "Move to workspace…" on a notebook: pick a workspace, then confirm what the move changes ([PagesState.notebookMove]). */
    data class MoveNotebook(val id: String) : TreeDialog

    /** "Move to…" for the pages picked in select mode ([PagesState.selectedPages]): the sections they can go to. */
    data class MovePages(val ids: List<String>) : TreeDialog

    /** Page sharing: people, invites and the public link. */
    data class Share(val pageId: String) : TreeDialog

    /** The page's saved versions, with Restore. */
    data class History(val pageId: String) : TreeDialog

    /** Lock a page, or (with [remove]) remove its lock. */
    data class Lock(val pageId: String, val remove: Boolean) : TreeDialog

    /** Unlock the account's locked pages with the locked-notes password. */
    object Unlock : TreeDialog

    /** Save the open page as a template (named). */
    data class SaveTemplate(val pageId: String) : TreeDialog

    /** The template new pages in a section start from. */
    data class DefaultTemplate(val sectionId: String) : TreeDialog

    /** "New page from template": pick a saved template (or built-in) for a new page in the section. */
    data class NewFromTemplate(val sectionId: String) : TreeDialog

    /** "Manage templates": rename or delete the workspace's saved templates. */
    object ManageTemplates : TreeDialog

    /** Print a section or notebook: All pages or Contents only. */
    data class Print(val kind: NodeKind, val id: String) : TreeDialog

    /** The Notes ribbon's Import menu: Markdown files (into a new page in [sectionId]) and From OneNote (the web's importer). */
    data class Import(val sectionId: String?) : TreeDialog
}

/** A page, section or notebook just moved to the Trash: what the toast's Undo restores (the web's `moveToTrash` toast, `trash.ts`). */
data class DeleteUndo(val notice: String, val kind: com.notivelo.core.TrashKind, val id: String, val workspaceId: String)

/** Tree editing state: the open dialog, a call in flight and the last error (shown in the dialog). */
@Immutable
data class PagesState(
    val dialog: TreeDialog? = null,
    val busy: Boolean = false,
    val error: String? = null,
    /** Favourite page ids, one list per device across every workspace, newest last (the web keeps them in `sidebarState`). */
    val favourites: List<String> = emptyList(),
    /** The Share and Version history dialogs' lists (ui/share). */
    val share: com.notivelo.app.ui.share.ShareState = com.notivelo.app.ui.share.ShareState(),
    val history: com.notivelo.app.ui.share.HistoryState = com.notivelo.app.ui.share.HistoryState(),
    /** The last delete that went to the Trash at once: the toast showing [DeleteUndo.notice] offers Undo ([PagesActions.undoDelete]). */
    val deleteUndo: DeleteUndo? = null,
    /** A page exported as Markdown, waiting to be handed to the share sheet ([PagesActions.clearExport] when done). */
    val export: ExportedText? = null,
    /** The "Default template" picker: the workspace's templates and the section's current choice. */
    val defaults: DefaultTemplates = DefaultTemplates(),
    /** The saved templates for "New page from template" and "Manage templates" (null until loaded). */
    val templateList: List<com.notivelo.core.TemplateInfo>? = null,
    /** A Markdown import waiting for the file picker ([ImportHost]). */
    val importRequest: ImportRequest? = null,
    /** A print job waiting for the system print dialog ([PrintHost]). */
    val print: PrintJob? = null,
    /** Import PDF…: the section the new page goes into, waiting for the file picker ([PdfImportHost]). */
    val pdfRequest: String? = null,
    /** "Move to workspace…": the workspace picked and what the dry run said the move changes (the confirm step); null: the picker. */
    val notebookMove: NotebookMovePlan? = null,
    /** Select mode of the page lists (a tap picks a page instead of opening it) and the pages picked, in the order they were picked. */
    val selecting: Boolean = false,
    val selectedPages: List<String> = emptyList(),
    /** The page a Shift-click ranges from (the last one Ctrl-clicked). */
    val pickAnchor: String? = null,
) {
    /** Everything transient dropped (dialog, busy, error, lists): what stays is the favourites and the page selection. */
    fun cleared(dialog: TreeDialog? = null) = PagesState(dialog = dialog, favourites = favourites, selecting = selecting, selectedPages = selectedPages, pickAnchor = pickAnchor)
}

/** A text file ready to share. */
@Immutable
/** [pdf]: [text] is the page's Markdown, to be laid out as a PDF when shared (ui/pages/PagePdf.kt). */
data class ExportedText(val name: String, val text: String, val pdf: Boolean = false)

/** The Default template dialog's data: [choice] is "inherit", "none" or a template id. */
@Immutable
data class DefaultTemplates(
    val loaded: Boolean = false,
    val templates: List<com.notivelo.core.TemplateInfo> = emptyList(),
    val choice: String = "inherit",
)

/** The tree's writes (see [PagesController]); the look scenes and tests that do not edit use [NoPagesActions]. */
interface PagesActions {
    fun open(dialog: TreeDialog) {}
    fun close() {}

    /** Create a notebook, a section or a page and open it (see [TreeDialog.Create]); blank names are refused for notebooks and sections. */
    fun create(kind: NodeKind, notebookId: String?, parentId: String?, name: String) {}

    /** A new untitled page at the end of [sectionId], opened at once (the row's +, "New page"). */
    fun newPage(sectionId: String) {}

    fun rename(kind: NodeKind, id: String, name: String) {}

    /**
     * Delete to the Trash (pages, sections, notebooks; 60 days). [keptNotice] (a page with open tasks, "Keep the N open tasks"): its open
     * tasks stay in the task list without a page, and this is the sentence shown afterwards.
     */
    fun delete(kind: NodeKind, id: String, keptNotice: String? = null) {}

    /**
     * "Delete" in a menu: a page or section goes to the Trash at once (the toast's Undo brings it back); a notebook asks first, and so
     * does a page with open tasks (what happens to them), as the web (`notesRows.tsx`, `trash.ts`).
     */
    fun askDelete(kind: NodeKind, id: String) {}

    /** The "moved to the Trash" toast's Undo: the item comes back from the Trash, with its tasks. */
    fun undoDelete() {}

    /** Duplicate a page or section next to the original ("(copy)"). */
    fun duplicate(kind: NodeKind, id: String) {}

    /** Move a page into [sectionId], or a section into notebook [notebookId] (under [parentSectionId] or at the top). */
    fun movePage(id: String, sectionId: String) {}

    /**
     * Several pages at once: start select mode (with [pageId] picked) or stop it, pick or let go a page, end the mode, and move the
     * picked [ids] to the end of [sectionId] in the order the lists show them.
     */
    fun togglePageSelect(pageId: String? = null) {}
    fun pickPage(id: String) {}
    /** A Ctrl-click ([range] false) or Shift-click on a page row with a mouse; [visible] is the row's list, top to bottom. Starts select mode. */
    fun clickPages(id: String, range: Boolean, visible: List<String>) {}
    fun endPageSelection() {}
    fun movePages(ids: List<String>, sectionId: String) {}
    fun moveSection(id: String, notebookId: String, parentSectionId: String?) {}

    /** Drag to reorder: the same moves with the place among the new siblings (`index`, 0 first; null: last). */
    fun placePage(id: String, sectionId: String, index: Int?) {}
    fun placeSection(id: String, notebookId: String, parentSectionId: String?, index: Int?) {}
    /** A notebook dragged in the notebook dropdown: its place among the other notebooks of its workspace. */
    fun placeNotebook(id: String, index: Int?) {}

    /** A drag of several picked pages: [ids] (in order, kept together) into [sectionId] at [index] among its other pages (null: last). */
    fun placePages(ids: List<String>, sectionId: String, index: Int?) {}
    fun copyPage(id: String, sectionId: String) {}

    /**
     * Move a notebook to another workspace: [planNotebookMove] asks what it would change (a dry run; the dialog then shows the confirm
     * step), [backFromNotebookMove] returns to the picker, [moveNotebookToWorkspace] moves it.
     */
    fun planNotebookMove(notebookId: String, workspaceId: String) {}
    fun backFromNotebookMove() {}
    fun moveNotebookToWorkspace(notebookId: String, workspaceId: String) {}
    fun copySection(id: String, notebookId: String) {}

    /** A notebook's or section's colour (#rrggbb), and a notebook's "shared" / "private" visibility. */
    fun setColor(kind: NodeKind, id: String, color: String) {}
    fun setNotebookVisibility(notebookId: String, visibility: String) {}

    /** Export the page as Markdown and hand it to the share sheet. */
    fun exportMarkdown(pageId: String) {}
    fun exportPdf(pageId: String) {}
    fun clearExport() {}

    /** Save the open page as a template, and choose / read a section's default template ("inherit", "none" or a template id). */
    fun saveAsTemplate(pageId: String, name: String) {}
    fun loadDefaults(sectionId: String) {}
    fun setDefaultTemplate(sectionId: String, choice: String) {}

    /** Read the workspace's templates; start a new page in [sectionId] from one; rename or delete one. */
    fun loadTemplateList() {}

    /** "Import Markdown…": ask for the files (into the open page, or a new page in a section), then import them. */
    fun requestImport(pageId: String?, sectionId: String?) {}
    fun clearImportRequest() {}

    /** Print a page, or a section or notebook (all its pages, or a contents list): the system print dialog (Save as PDF). */
    fun printNode(kind: NodeKind, id: String, allPages: Boolean) {}
    fun clearPrint() {}
    fun importMarkdown(request: ImportRequest, files: List<ImportFile>) {}
    fun newPageFromTemplate(sectionId: String, templateId: String) {}
    fun renameTemplate(templateId: String, name: String) {}
    fun deleteTemplate(templateId: String) {}

    /** Lock a page (only you can see it), remove a lock with the password, unlock the locked pages with the password. */
    /** Page options › "Print page colour": kept on this device ([PrintPrefs]). */
    fun setPrintColour(on: Boolean) {}

    /** Import PDF… (page and section menus): pick a PDF ([PagesState.pdfRequest]), then [importPdfFile] makes a page in [sectionId] with it as a printout. */
    fun importPdf(sectionId: String?) {}
    fun clearPdfRequest() {}
    fun importPdfFile(sectionId: String, file: com.notivelo.app.media.PickedFile, cacheDir: java.io.File) {}

    fun lockPage(pageId: String) {}
    fun removeLock(pageId: String, password: String) {}
    fun unlockNotes(password: String) {}

    /** "Copy link": the page's web address (null with no workspace), and the "Link copied" notice once it is on the clipboard. */
    fun pageLink(pageId: String): String? = null
    fun linkCopied() {}

    /** Pin a page to the sidebar's Favourites, or take it off (device-local). */
    fun toggleFavourite(pageId: String) {}

    /** A favourite dragged just before or after another one (device-local). */
    fun moveFavourite(pageId: String, targetId: String, after: Boolean) {}

    /** The Share dialog's and Version history's calls (ui/share). */
    val share: com.notivelo.app.ui.share.ShareActions get() = com.notivelo.app.ui.share.NoShareActions
    val history: com.notivelo.app.ui.share.HistoryActions get() = com.notivelo.app.ui.share.NoHistoryActions
}

object NoPagesActions : PagesActions

/** The eight colours of the sidebar's colour row (the web's `PALETTE`). */
val TreeColors = listOf("#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#64748b")

/** Pure rules of the tree menus (tested in `TreeEditsTest`). */
object TreeRules {
    /** Sections nest up to 3 levels (the server refuses a 4th). */
    const val MAX_SECTION_DEPTH = 3

    fun sectionDepth(index: TreeIndex, section: Section): Int {
        var depth = 1
        var parent = index.parentOf(section)
        while (parent != null && depth < 10) {
            depth++
            parent = index.parentOf(parent)
        }
        return depth
    }

    fun canAddSubsection(index: TreeIndex, section: Section) = sectionDepth(index, section) < MAX_SECTION_DEPTH

    /** Notebook and section names are 1 to 100 characters after trimming; a page title may be empty (up to 300). */
    fun nameOk(kind: NodeKind, name: String): Boolean {
        val t = name.trim()
        return when (kind) {
            NodeKind.Page -> t.length <= 300
            else -> t.isNotEmpty() && t.length <= 100
        }
    }

    /** A rename needs a name: an emptied page title is not saved (the web's sidebar rename ignores an empty one). */
    fun renameOk(kind: NodeKind, name: String) = nameOk(kind, name) && name.isNotBlank()

    /** What a visibility change says: "Notebook is now private to you" (with how many page shares by others ended) or shared again. */
    fun visibilityNotice(toPrivate: Boolean, endedShares: Int): String = when {
        !toPrivate -> "Notebook shared with the workspace"
        endedShares > 0 -> "Notebook is now private to you; $endedShares page ${if (endedShares == 1) "share" else "shares"} by others ended"
        else -> "Notebook is now private to you"
    }

    /** A file name for an export: the title with characters files cannot have turned into "_" (never empty). */
    fun fileName(title: String, extension: String): String {
        val clean = title.trim().replace(Regex("[\\\\/:*?\"<>|]"), "_").take(80).trim()
        return (clean.ifEmpty { "Untitled" }) + "." + extension
    }

    /** What the Markdown export shows for each task of the workspace that sits on the page: shown with its title, state and date. */
    fun taskLines(tasks: List<com.notivelo.core.Task>, pageId: String): Map<String, com.notivelo.core.TaskLineInput> =
        tasks.filter { it.pageId == pageId }.associate { it.id to com.notivelo.core.TaskLineInput.Shown(it.title, it.done, it.dueDate) }

    fun nameOf(index: TreeIndex, kind: NodeKind, id: String): String? = when (kind) {
        NodeKind.Notebook -> index.notebook(id)?.name
        NodeKind.Section -> index.section(id)?.name
        NodeKind.Page -> index.page(id)?.title?.ifEmpty { "Untitled" }
    }

    fun noun(kind: NodeKind) = when (kind) {
        NodeKind.Notebook -> "notebook"
        NodeKind.Section -> "section"
        NodeKind.Page -> "page"
    }

    /** How many open top-level tasks sit on the page: above none, deleting it asks what happens to them (the web's `moveToTrash`). */
    fun openTasksOnPage(tasks: List<com.notivelo.core.Task>, pageId: String): Int = tasks.count { it.pageId == pageId && it.parentId == null && !it.done }

    /** The delete confirmation's text. */
    /** Whether a delete asks first: only a notebook, and a page with open tasks (the web's `moveToTrash`). */
    fun deleteAsks(kind: NodeKind, openTasks: Int) = kind == NodeKind.Notebook || (kind == NodeKind.Page && openTasks > 0)

    /** "Restored to Work / Plans" when its old place is gone, else "Restored" (the web's `restoreFromTrash`). */
    fun restored(movedTo: String?) = if (movedTo.isNullOrBlank()) "Restored" else "Restored to $movedTo"

    /** The Undo the shell's toast offers: only while it shows the sentence of that delete. */
    fun undoShown(notice: String?, undo: DeleteUndo?) = notice != null && undo?.notice == notice

    fun deleteTitle(kind: NodeKind, name: String) = "Delete ${noun(kind)} \"$name\"?"

    fun deleteBody(kind: NodeKind) = when (kind) {
        NodeKind.Page -> "It moves to the Trash for 60 days. Its tasks go to the Trash with it."
        NodeKind.Section -> "It moves to the Trash for 60 days with its subsections and pages. Their tasks go to the Trash too."
        NodeKind.Notebook -> "It moves to the Trash for 60 days with its sections and pages. Their tasks go to the Trash too."
    }

    /** A place a page or section can go: a section row ("Notebook › Section › Sub") or a notebook row (sections only). */
    @Immutable
    data class Target(val notebookId: String, val sectionId: String?, val label: String, val depth: Int, val enabled: Boolean)

    /**
     * The destinations of the Move / Copy picker, in tree order. A page goes into any section. A section goes to a notebook's top
     * level or under a section that is not itself, inside itself or already at the deepest level (its own subtree adds levels).
     */
    fun targets(index: TreeIndex, kind: NodeKind, id: String): List<Target> {
        val out = mutableListOf<Target>()
        val moving = if (kind == NodeKind.Section) index.section(id) else null
        val height = moving?.let { subtreeHeight(index, it) } ?: 0
        fun walk(nb: Notebook, parent: Section, depth: Int) {
            val self = moving != null && (parent.id == moving.id || isInside(index, parent, moving))
            if (!self) {
                // A section placed under [parent] sits at depth + 1 and its own subsections below that.
                val ok = kind == NodeKind.Page || depth + 1 + height <= MAX_SECTION_DEPTH
                out += Target(nb.id, parent.id, parent.name, depth, ok)
                for (c in index.sections(parent)) walk(nb, c, depth + 1)
            }
        }
        for (nb in index.notebooks) {
            if (kind == NodeKind.Section) out += Target(nb.id, null, nb.name, 0, true)
            for (s in index.sections(nb)) walk(nb, s, 1)
        }
        return out
    }

    /** What the Move picker's filter looks in: "Notebook › Section › Sub" for a section, the notebook's name for its own row (sectionPathLabel). */
    fun targetPath(index: TreeIndex, t: Target): String {
        val names = mutableListOf<String>()
        var s = t.sectionId?.let { index.section(it) }
        var n = 0
        while (s != null && n++ < 10) {
            names.add(0, s.name)
            s = index.parentOf(s)
        }
        return (listOfNotNull(index.notebook(t.notebookId)?.name) + names).joinToString(" › ")
    }

    /** The destinations the picker's "Filter" box leaves: those whose path holds [query], in any case; all of them while it is empty (MoveDialog.tsx). */
    fun filterTargets(index: TreeIndex, targets: List<Target>, query: String): List<Target> {
        val needle = query.trim().lowercase()
        return if (needle.isEmpty()) targets else targets.filter { targetPath(index, it).lowercase().contains(needle) }
    }

    /** Levels a section brings with it: 0 for a leaf. */
    fun subtreeHeight(index: TreeIndex, s: Section): Int = (index.sections(s).maxOfOrNull { subtreeHeight(index, it) + 1 }) ?: 0

    /** Whether [s] sits somewhere below [ancestor]. */
    fun isInside(index: TreeIndex, s: Section, ancestor: Section): Boolean {
        var p = index.parentOf(s)
        var n = 0
        while (p != null && n++ < 10) {
            if (p.id == ancestor.id) return true
            p = index.parentOf(p)
        }
        return false
    }

    /**
     * What a tap on a section row opens (navState.ts `sectionTarget`): the page last open in it ([last]) while it is still there, else
     * its first page; none when it has no pages (the section's own screen opens).
     */
    fun sectionTarget(index: TreeIndex, section: Section, last: String?): PageMeta? {
        val pages = index.pages(section)
        return pages.firstOrNull { it.id == last } ?: pages.firstOrNull()
    }

    /** "Notebook › Section" path of a page (the Move dialog's "from"). */
    fun path(index: TreeIndex, page: PageMeta): String {
        val s = index.section(page.sectionId) ?: return ""
        val nb: Notebook? = index.notebookOf(s)
        return listOfNotNull(nb?.name, s.name).joinToString(" › ")
    }
}

/**
 * You can change what is in notebook [notebookId] (`canEdit` in notesRows.tsx): not as a viewer of the notebook or of its workspace.
 * Viewers aren't offered New page, Rename, Duplicate, Move, Delete and the like (they would only end in "You can only view").
 */
fun com.notivelo.app.data.AppState.canEditNotebook(notebookId: String?): Boolean =
    preview || (canEdit(notebookId) && workspaceNamed(workspaceOfNotebook(notebookId))?.role != "viewer")

/** [canEditNotebook] for the notebook a section is in. */
fun com.notivelo.app.data.AppState.canEditSection(sectionId: String?): Boolean =
    canEditNotebook(tree?.sections?.firstOrNull { it.id == sectionId }?.notebookId)

/** You can change a page: [canEditNotebook] for one in your notebooks, the share for one only shared with you ([com.notivelo.app.data.PageRights]). */
fun com.notivelo.app.data.AppState.canEditPage(pageId: String?): Boolean {
    if (preview) return true
    val page = tree?.pages?.firstOrNull { it.id == pageId }
    return com.notivelo.app.data.PageRights.canEdit(page != null, canEditSection(page?.sectionId), extras.shared.firstOrNull { it.id == pageId }?.canEdit)
}

/** What a refused change says; null when you can edit the page, or it is not known here (yet). */
fun com.notivelo.app.data.AppState.viewOnlyNotice(pageId: String?): String? {
    if (pageId == null || canEditPage(pageId)) return null
    if (tree?.pages?.any { it.id == pageId } == true) {
        return if (workspaceNamed(workspaceOfPage(pageId))?.role == "viewer") "You can only view this workspace." else "You can view this notebook but not edit it."
    }
    return if (extras.shared.any { it.id == pageId }) "You can only view this page." else null
}

/**
 * The words of deleting a page that has open tasks (the web's `moveToTrash`, src/lib/trash.ts): the count in the question and the notice
 * afterwards. The sentences are the string catalog's (deletePage.*, with their `%1$s`), passed in so the unit tests cover this.
 */
object DeletePageRules {
    data class Words(
        val openTaskOne: String, val openTasks: String, val taskOne: String, val tasks: String,
        val moved: String, val movedWith: String, val withTasks: String, val kept: String,
    )

    /** "1 open task" / "3 open tasks". */
    fun count(n: Int, one: String, many: String): String = if (n == 1) one else many.format(n.toString())

    /** "Moved to Trash." with what went along ([tasks]) and what stayed ([kept]), joined as the web does. */
    fun toast(tasks: Int, kept: Int, w: Words): String {
        val bits = buildList {
            if (tasks > 0) add(w.withTasks.format(count(tasks, w.taskOne, w.tasks)))
            if (kept > 0) add(w.kept.format(count(kept, w.openTaskOne, w.openTasks)))
        }
        return if (bits.isEmpty()) w.moved else w.movedWith.format(bits.joinToString("; "))
    }
}
