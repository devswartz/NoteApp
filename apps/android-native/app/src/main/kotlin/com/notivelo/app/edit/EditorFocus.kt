package com.notivelo.app.edit

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notivelo.core.CodeLanguage
import com.notivelo.core.TableState
import com.notivelo.core.ViewActive

/**
 * The box being edited, as the shell sees it (the tablet ribbon, its menus): Apple's `EditorFocus.shared`. The edited
 * [BoxTextView] registers itself while attached and publishes what the ribbon shows (the active marks and block, the table and
 * the code language at the caret) after every change; the ribbon's buttons run engine commands through it. One box is edited at
 * a time, so one holder is enough. Compose state, so the ribbon redraws when the selection moves.
 */
object EditorFocus {
    private var view: BoxTextView? = null

    /** Marks and block at the selection; null when no box is being edited. */
    var active by mutableStateOf<ViewActive?>(null)
        private set

    /** The table around the caret, null outside tables. */
    var table by mutableStateOf<TableState?>(null)
        private set

    /** The language of the code block at the caret ("" = auto-detect), null outside code blocks. */
    var codeLanguage by mutableStateOf<String?>(null)
        private set

    /** The languages a code block can have, Auto-detect first (read once from the engine). */
    var codeLanguages: List<CodeLanguage> = emptyList()
        private set

    internal fun attach(v: BoxTextView) {
        view = v
        publish(v)
        // The canvas menu's Paste of text or a picture: into the box it made, once that box opens.
        val asked = pasteAsked
        if (asked != 0L) {
            pasteAsked = 0L
            if (System.currentTimeMillis() - asked < 5000L) v.post { if (v.isAttachedToWindow && view === v) { v.doPaste(); v.onEdited?.invoke() } }
        }
        // The link menu's Edit link / Remove link on a drawn box (ui/page/NoteLinks.kt): once the box opens with the caret at the link
        // (the view's own first post), the link editor opens on the link, or the link's mark comes off.
        val link = linkAsked
        if (link != 0L) {
            linkAsked = 0L
            val remove = linkRemove
            if (System.currentTimeMillis() - link < 5000L) v.post {
                v.post {
                    if (v.isAttachedToWindow && view === v && v.openLinkEditor() && remove) v.removeLink()
                }
            }
        }
    }

    /** When the link menu asked for its link to be edited or removed once its box opens (0: none asked); [linkRemove]: removed. */
    private var linkAsked = 0L
    private var linkRemove = false

    /** The next box opened for editing (within a few seconds) opens the link editor on the link at the caret, or [remove]s that link. */
    fun linkWhenOpened(remove: Boolean) {
        linkAsked = System.currentTimeMillis()
        linkRemove = remove
    }

    /** When Paste on empty canvas made a box for the clipboard's text or picture (0: none asked). */
    private var pasteAsked = 0L

    /** The next box opened for editing (within a few seconds) pastes the clipboard: the canvas menu's Paste of text or a picture. */
    fun pasteWhenOpened() {
        pasteAsked = System.currentTimeMillis()
    }

    internal fun detach(v: BoxTextView) {
        if (view !== v) return
        view = null
        active = null
        table = null
        codeLanguage = null
    }

    /** The view's frame changed: read what the ribbon shows again. */
    internal fun publish(v: BoxTextView) {
        if (view !== v) return
        val e = v.input.engine
        active = v.input.render.active
        table = e.tableState()
        codeLanguage = e.codeLanguage()
        if (codeLanguages.isEmpty() && codeLanguage != null) codeLanguages = e.codeLanguages()
    }

    /** A box is being edited (its view is on screen). */
    val editing: Boolean get() = view != null

    /** Run an engine command on the edited box (a ribbon button); false when nothing is edited or the engine refused. */
    fun run(name: String, args: String = "{}"): Boolean = view?.runFormat(name, args) ?: false

    /** A task-model edit on the edited box if it holds task line [taskId] (the line menu); false when it doesn't. */
    fun editTaskLine(taskId: String, work: (TextEngine) -> Unit): Boolean {
        val v = view ?: return false
        if (taskId !in v.input.engine.boxTaskIds()) return false
        v.engineEdit(work)
        return true
    }

    /**
     * The Task menu's "current task" (docs/design/notes-task-dropdown.md): a selected task line or the one whose title has the keyboard, else
     * the task whose notes the caret is in. Null when no box is edited or the caret is in no task.
     */
    fun currentTaskId(): String? {
        val e = view?.input?.engine ?: return null
        e.selectedTaskIds().firstOrNull()?.let { return it }
        val place = e.taskPlace() ?: return null
        return place.parentTaskId ?: place.afterTaskId
    }

    /** The Task menu's "Paste task" at the caret (the box's Ctrl+V of a task clipboard); false: nothing to paste or no box edited. */
    fun pasteTaskClip(): Boolean = view?.pasteTaskClip() ?: false

    /** Ctrl+K is the link editor's: the box being edited has text selected or its caret in a link ([LinkEdit.wantsKey]). False: the palette's. */
    fun linkKeyWanted(): Boolean = view?.linkKeyWanted() ?: false

    /** The ribbon's Link: the link editor on the selection. */
    fun openLinkEditor(): Boolean = view?.openLinkEditor() ?: false

    /** The ribbon's Link to page: types `[[`, which opens the page menu at the caret (the web inserts the same text). */
    fun startPageLink(): Boolean = view?.typeText("[[") ?: false

    /** The ribbon's Divider: the slash menu's Divider (Apple's `insertDivider`). */
    fun insertDivider(): Boolean = view?.insertDivider() ?: false

    /** Comment on the selection of the edited box (ui/page/Comments.kt): the quote, or null when nothing is selected. */
    fun startComment(threadId: String): String? = view?.startComment(threadId)
}
