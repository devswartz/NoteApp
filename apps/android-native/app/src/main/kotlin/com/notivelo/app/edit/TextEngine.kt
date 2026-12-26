package com.notivelo.app.edit

import com.notivelo.core.BlockSlice
import com.notivelo.core.ClipboardData
import com.notivelo.core.CodeLanguage
import com.notivelo.core.TableState
import com.notivelo.core.EditorSession
import com.notivelo.core.ViewRender

/**
 * The part of the core's `EditorSession` a box's text view uses (EDITOR.md 10.2), in Int offsets of the view's text
 * (UTF-16 units). [CoreTextEngine] is the real one; the tests and the look scenes bring their own. Calls are local
 * (a mutex in the core) and cheap: they run on the UI thread.
 */
interface TextEngine {
    /** One frame: text, line table, selection, marked text, the open menu, undo state (`view_render`). */
    fun render(): ViewRender
    fun insertText(text: String)
    fun key(chord: String): Boolean
    fun command(name: String, argsJson: String): Boolean
    fun paste(html: String, text: String): Boolean
    fun copy(): ClipboardData
    fun cut(): ClipboardData
    fun undo(): Boolean
    fun redo(): Boolean
    fun setSelection(anchor: Int, head: Int)
    /** A caret at view offset `offset` taken as the engine position as is (beside a picture: between blocks), not moved
     * to the nearest text as `setSelection` does. */
    fun setCaretBeside(offset: Int) = setSelection(offset, offset)
    fun setComposition(text: String, selStart: Int, selEnd: Int)
    fun commitComposition(text: String)
    fun finishComposition()
    fun cancelComposition()
    fun replaceRange(from: Int, to: Int, text: String): Boolean
    fun moveHighlight(delta: Int): Boolean
    fun pickSuggestion(): Boolean
    fun dismissSuggestion(): Boolean
    fun close() {}

    /** The other people's carets in this box (drawn as thin coloured bars). */
    fun setRemoteCursors(cursors: List<com.notivelo.core.RemoteCursor>) {}

    /** The table around the caret (header row, can merge, can split); null outside tables. */
    fun tableState(): TableState? = null

    /** The language of the code block at the caret ("" = auto-detect); null outside code blocks. */
    fun codeLanguage(): String? = null

    /** The languages a code block can have, Auto-detect first. */
    fun codeLanguages(): List<CodeLanguage> = emptyList()

    /** Replace the whole title of the task line that has the keyboard (`focus_task_id`); false when none has it. */
    fun replaceTitle(text: String): Boolean = false

    // Picked lines (the web's linePicks: Ctrl-tap keeps lines beside the selection) and blocks moved by the grip.

    /** How many ranges are picked (not counting the live selection). */
    fun pickCount(): Int = 0

    /** The picks and the live selection, merged and in order: what draws as picked. */
    fun pickRanges(): List<IntRange> = emptyList()

    /** Pick or unpick the line holding [offset]; true when it is picked afterwards. */
    fun pickToggleLine(offset: Int): Boolean = false

    /** Drop the picks ([collapse]: the selection becomes a caret too). */
    fun pickClear(collapse: Boolean) {}
    fun pickCopy(): ClipboardData = ClipboardData("", "")
    fun pickCut(): ClipboardData = ClipboardData("", "")
    fun pickDelete(): Boolean = false
    fun pickIndent(): Boolean = false
    fun pickOutdent(): Boolean = false
    fun pickMove(up: Boolean): Boolean = false

    /** The picks' blocks go before or after the block holding [to] (one undo step). */
    fun pickMoveTo(to: Int, after: Boolean): Boolean = false

    /** The view range of the block holding [offset] (a list item with its nested lines, or the top-level block). */
    fun blockExtent(offset: Int): IntRange? = null

    /** Move the block holding [from] before or after the block holding [to], in this box (one undo step). */
    fun moveBlock(from: Int, to: Int, after: Boolean): Boolean = false

    /** Take the block holding [offset] out of this box (one undo step; `undo` puts it back). */
    fun takeBlock(offset: Int): BlockSlice? = null

    /** The index among the box's top-level blocks of the block holding [offset] (plus one when [after]): `moveImage`'s index. */
    fun blockIndexAt(offset: Int, after: Boolean): Int? = null

    /** Take the picked lines' blocks out of this box as one slice (one undo step). */
    fun takePicks(): BlockSlice? = null

    /** Put a taken slice before or after the block holding [offset] (one undo step). */
    fun insertBlockAt(offset: Int, slice: BlockSlice, after: Boolean): Boolean = false

    // The task model in a box (the core's `EditorSession` task calls; data/TaskModelOps.kt).

    /** Where tasks pasted at the caret go (this box and, live, the page); null: not available. */
    fun taskPlace(): com.notivelo.core.TaskPlace? = null

    /** The task lines the selection covers, top-level ones in order (a caret in a task's title counts). */
    fun selectedTaskIds(): List<String> = emptyList()

    /** Every task line in the box, in order. */
    fun boxTaskIds(): List<String> = emptyList()

    /** The completed tasks the view hides now ("Show completed tasks" off): Tab, Backspace, Delete and line moves pass over them. */
    fun setHiddenTasks(ids: List<String>) {}

    /** The selection's whole blocks as editor JSON (a task clipboard's fragment). */
    fun selectionJson(): String? = null

    /** After a task cut: the selected text around the task lines goes (the lines stay until pasted). False: nothing but task lines. */
    fun cutAroundTasks(): Boolean = false

    /** Paste editor JSON blocks at the caret (a task clipboard's text around the tasks). */
    fun pasteFragmentJson(json: String): Boolean = false

    /** "Copy link" pasted: a `taskLink` chip per task at the caret. */
    fun insertTaskLinks(ids: List<String>): Boolean = false

    /** "Make checklist item": the task line becomes a checklist line; its task goes to Trash. */
    fun taskToChecklistItem(taskId: String, checked: Boolean): Boolean = false

    /** A checklist item's box tapped: tick or untick the item whose line holds view offset [offset]; the caret stays. */
    fun toggleChecked(offset: Int): Boolean = false

    /** "Add subtask": an empty subtask line at the end of the task's notes, its title focused. */
    fun addSubtask(parentTaskId: String): String? = null

    /** Take task lines out without deleting their tasks (a box that isn't live, after a move away). */
    fun dropTaskLines(ids: List<String>): Boolean = false
}

/** [TextEngine] over a core session (`EditorSession.openLive` on a box of the open page). */
class CoreTextEngine(val session: EditorSession) : TextEngine {
    override fun render(): ViewRender = session.viewRender()
    override fun setRemoteCursors(cursors: List<com.notivelo.core.RemoteCursor>) = session.setRemoteCursors(cursors)
    override fun insertText(text: String) = session.insertText(text)
    override fun key(chord: String): Boolean = session.key(chord)
    override fun command(name: String, argsJson: String): Boolean = try {
        session.command(name, argsJson)
    } catch (e: Exception) {
        false
    }

    override fun paste(html: String, text: String): Boolean = session.paste(html, text)
    override fun copy(): ClipboardData = session.copy()
    override fun cut(): ClipboardData = session.cut()
    override fun undo(): Boolean = session.undo()
    override fun redo(): Boolean = session.redo()
    override fun setSelection(anchor: Int, head: Int) = session.setViewSelection(anchor.toUInt(), head.toUInt())
    override fun setCaretBeside(offset: Int) {
        val p = session.viewOffsetToPos(offset.toUInt())
        session.setSelection(p, p)
    }
    override fun setComposition(text: String, selStart: Int, selEnd: Int) =
        session.setComposition(text, selStart.toUInt(), selEnd.toUInt())

    override fun commitComposition(text: String) = session.commitComposition(text)
    override fun finishComposition() = session.finishComposition()
    override fun cancelComposition() = session.cancelComposition()
    override fun replaceRange(from: Int, to: Int, text: String): Boolean = session.replaceViewRange(from.toUInt(), to.toUInt(), text)
    override fun moveHighlight(delta: Int): Boolean = session.moveSuggestionHighlight(delta)
    override fun pickSuggestion(): Boolean = session.pickSuggestion()
    override fun dismissSuggestion(): Boolean = session.dismissSuggestion()
    override fun close() {
        session.close()
    }

    override fun tableState(): TableState? = try {
        session.tableState()
    } catch (e: Exception) {
        null
    }

    override fun codeLanguage(): String? = try {
        session.codeLanguage()
    } catch (e: Exception) {
        null
    }

    override fun replaceTitle(text: String): Boolean = try {
        session.viewRender().focusTaskId != null && session.replaceRange(0u, 1_000_000u, text)
    } catch (e: Exception) {
        false
    }

    override fun codeLanguages(): List<CodeLanguage> = try {
        session.codeLanguages()
    } catch (e: Exception) {
        emptyList()
    }

    override fun pickCount(): Int = safe(0) { session.pickCount().toInt() }
    override fun pickRanges(): List<IntRange> = safe(emptyList()) {
        session.pickRanges().map { minOf(it.anchor, it.head).toInt() until maxOf(it.anchor, it.head).toInt() }
    }
    override fun pickToggleLine(offset: Int): Boolean = safe(false) { session.pickToggleLine(offset.toUInt()) }
    override fun pickClear(collapse: Boolean) = safe(Unit) { session.pickClear(collapse) }
    override fun pickCopy(): ClipboardData = safe(ClipboardData("", "")) { session.pickCopy() }
    override fun pickCut(): ClipboardData = safe(ClipboardData("", "")) { session.pickCut() }
    override fun pickDelete(): Boolean = safe(false) { session.pickDelete() }
    override fun pickIndent(): Boolean = safe(false) { session.pickIndent() }
    override fun pickOutdent(): Boolean = safe(false) { session.pickOutdent() }
    override fun pickMove(up: Boolean): Boolean = safe(false) { session.pickMove(up) }
    override fun pickMoveTo(to: Int, after: Boolean): Boolean = safe(false) { session.pickMoveTo(to.toUInt(), after) }
    override fun blockExtent(offset: Int): IntRange? = safe(null) {
        session.blockExtent(offset.toUInt())?.let { minOf(it.anchor, it.head).toInt() until maxOf(it.anchor, it.head).toInt() }
    }
    override fun moveBlock(from: Int, to: Int, after: Boolean): Boolean = safe(false) { session.moveBlock(from.toUInt(), to.toUInt(), after) }
    override fun takeBlock(offset: Int): BlockSlice? = safe(null) { session.takeBlock(offset.toUInt()) }
    override fun blockIndexAt(offset: Int, after: Boolean): Int? = safe(null) { session.blockIndexAt(offset.toUInt(), after)?.toInt() }
    override fun takePicks(): BlockSlice? = safe(null) { session.takePicks() }
    override fun insertBlockAt(offset: Int, slice: BlockSlice, after: Boolean): Boolean =
        safe(false) { session.insertBlockAt(offset.toUInt(), slice, after) }

    override fun taskPlace(): com.notivelo.core.TaskPlace? = safe(null) { session.taskPlace() }
    override fun selectedTaskIds(): List<String> = safe(emptyList()) { session.selectedTaskIds() }
    override fun boxTaskIds(): List<String> = safe(emptyList()) { session.boxTaskIds() }
    override fun setHiddenTasks(ids: List<String>) = safe(Unit) { session.setHiddenTasks(ids) }
    override fun selectionJson(): String? = safe(null) { session.selectionJson() }
    override fun cutAroundTasks(): Boolean = safe(false) { session.cutAroundTasks() }
    override fun pasteFragmentJson(json: String): Boolean = safe(false) { session.pasteFragmentJson(json) }
    override fun insertTaskLinks(ids: List<String>): Boolean = safe(false) { session.insertTaskLinks(ids) }
    override fun taskToChecklistItem(taskId: String, checked: Boolean): Boolean = safe(false) { session.taskToChecklistItem(taskId, checked) }
    override fun toggleChecked(offset: Int): Boolean = safe(false) { session.toggleChecked(offset.toUInt()) }
    override fun addSubtask(parentTaskId: String): String? = safe(null) { session.addSubtask(parentTaskId) }
    override fun dropTaskLines(ids: List<String>): Boolean = safe(false) { session.dropTaskLines(ids) }

    private inline fun <T> safe(fallback: T, f: () -> T): T = try {
        f()
    } catch (e: Exception) {
        fallback
    }
}

/** The box being edited: its id, the engine, and where the first tap landed (box-relative px) to put the caret there. */
class EditingBox(val boxId: String, val engine: TextEngine, val tapX: Float = -1f, val tapY: Float = -1f)
