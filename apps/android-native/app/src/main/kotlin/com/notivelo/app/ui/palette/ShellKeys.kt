package com.notivelo.app.ui.palette

import android.view.KeyEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberUpdatedState
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Phase
import com.notivelo.app.data.ShellActions

/** What a hardware chord asks of the shell. */
enum class ShellKey { Palette, Shortcuts, ToggleSidebar, ToggleRibbon, NextRegion, PreviousRegion, FindInPage, FindNext, FindPrevious, Print, Undo, Redo }

/**
 * The shell's hardware-keyboard shortcuts (tablets, phones with a keyboard, ChromeOS), the web's global ones: Ctrl+K opens the palette (Ctrl+Shift+F
 * too; Ctrl+F as well when no page is open; with a page open Ctrl+F finds in it, Ctrl+G / F3 and Shift with them step through the matches, as the Mac),
 * Ctrl+Z and Ctrl+Shift+Z / Ctrl+Y undo and redo on the view in hand when no box is being edited (the box has its own: the page's steps, or on the
 * Tasks views the last batch task change),
 * Ctrl+P prints the open page (Page options › Print, the web's browser print),
 * Ctrl+/ (Ctrl+?) the shortcuts overlay, Ctrl+\ hides the sidebar, Ctrl+F1 collapses the ribbon, F6 and Shift+F6 cycle the regions. Meta counts as Ctrl.
 * The plain keys (`?`, `q`, `n`, `g t` ..) are [PlainKeys]: only when nothing is being typed into and no overlay is open.
 */
object ShellKeys {
    /**
     * [editing]: a box is being edited (it has its own undo).
     * [pageOpen]: a page is on screen, so Ctrl+F is Find in page (the all-pages search keeps Ctrl+K and Ctrl+Shift+F).
     * [linkKey]: Ctrl+K belongs to the link editor: the box being edited has text selected or its caret in a link ([LinkEdit.wantsKey], the
     * web's editor answers before the global keys only then). With a bare caret Ctrl+K opens the palette as everywhere else.
     */
    fun resolve(keyCode: Int, ctrl: Boolean, shift: Boolean, alt: Boolean, editing: Boolean, pageOpen: Boolean = false, linkKey: Boolean = editing): ShellKey? {
        if (keyCode == KeyEvent.KEYCODE_F6 && !ctrl && !alt) return if (shift) ShellKey.PreviousRegion else ShellKey.NextRegion
        if (keyCode == KeyEvent.KEYCODE_F3 && !ctrl && !alt) return if (!pageOpen) null else if (shift) ShellKey.FindPrevious else ShellKey.FindNext
        if (!ctrl || alt) return null
        return when (keyCode) {
            KeyEvent.KEYCODE_F1 -> if (shift) null else ShellKey.ToggleRibbon
            KeyEvent.KEYCODE_K -> if (linkKey || shift) null else ShellKey.Palette
            KeyEvent.KEYCODE_F -> if (shift || !pageOpen) ShellKey.Palette else ShellKey.FindInPage
            KeyEvent.KEYCODE_G -> if (!pageOpen) null else if (shift) ShellKey.FindPrevious else ShellKey.FindNext
            KeyEvent.KEYCODE_P -> if (shift || !pageOpen) null else ShellKey.Print
            KeyEvent.KEYCODE_Z -> if (editing) null else if (shift) ShellKey.Redo else ShellKey.Undo
            KeyEvent.KEYCODE_Y -> if (editing || shift) null else ShellKey.Redo
            KeyEvent.KEYCODE_SLASH -> ShellKey.Shortcuts
            KeyEvent.KEYCODE_BACKSLASH -> if (shift) null else ShellKey.ToggleSidebar
            else -> null
        }
    }
}

/**
 * The web's plain shortcuts (`useShortcutListener` with shell/commands.tsx): `?` the shortcuts overlay, `q` New task, `n` New page, and
 * "g then x" to go somewhere (t Today, m My tasks, u Upcoming, e Team, a All tasks, c Calendar, n Notes, v Activity, r Trash,
 * s Settings), the second key within [SEQUENCE_MS]. [resolve] answers a palette command id (or [NEW_PAGE]); the caller only asks with
 * no Ctrl, Alt or Meta, nothing being typed into and no overlay open. Letters need Shift up (as the web's), `?` is Shift+/.
 */
class PlainKeys {
    private var gAt: Long = -1

    /** [char]: the key's character with its meta state ('Q' with Shift); [time]: the event's time in ms. */
    fun resolve(char: Char, shift: Boolean, time: Long): String? {
        val letter = char.isLetter()
        if (letter && shift) { gAt = -1; return null }
        val c = char.lowercaseChar()
        val pending = gAt >= 0 && time - gAt in 0 until SEQUENCE_MS
        gAt = -1
        if (pending) GO[c]?.let { return it }
        return when (c) {
            '?' -> "app.shortcuts"
            'q' -> "tasks.new"
            'n' -> NEW_PAGE
            'g' -> { gAt = time; null }
            else -> null
        }
    }

    /** Forgets a started "g" (a key went elsewhere: typing, an overlay, a chord). */
    fun reset() { gAt = -1 }

    companion object {
        const val SEQUENCE_MS = 1200L
        const val NEW_PAGE = "pages.new"
        val GO: Map<Char, String> = mapOf(
            't' to "nav.today", 'm' to "nav.my", 'u' to "nav.upcoming", 'e' to "nav.team", 'a' to "nav.all",
            'c' to "nav.calendar", 'n' to "nav.notes", 'v' to "nav.activity", 'r' to "nav.trash", 's' to "nav.settings",
        )
    }
}

/**
 * The activity hands every key to [handler] first (Compose's own key modifiers never see a key a native text view has focus for), with
 * whether the focused view takes text (a box, a text field): the plain keys stay out of the way then.
 */
object ShellKeyDispatcher {
    @Volatile var handler: ((KeyEvent, () -> Boolean) -> Boolean)? = null

    fun handle(event: KeyEvent, typing: () -> Boolean = { false }): Boolean = handler?.invoke(event, typing) ?: false
}

/** Region cycling for F6: moves to the next region that takes focus; [focusRegion] reports whether one did. */
object Regions {
    fun order(count: Int, from: Int, delta: Int): List<Int> =
        if (count <= 0) emptyList() else (1..count).map { ((from + delta * it) % count + count) % count }
}

/** What the shell can focus for F6: set by the tablet shell (ribbon, rail, sidebar, content), empty on phones. */
class RegionFocus {
    var count: Int = 0
    var current: Int = -1
    var focus: (Int) -> Boolean = { false }

    fun cycle(delta: Int) {
        for (i in Regions.order(count, current, delta)) {
            if (focus(i)) { current = i; return }
        }
    }
}

/** Installs the chords for a signed-in shell; Root calls it once. */
@Composable
fun ShellKeyHost(state: AppState, actions: ShellActions, ui: ShellUi) {
    val latest = rememberUpdatedState(state)
    DisposableEffect(ui, actions) {
        val plain = PlainKeys()
        ShellKeyDispatcher.handler = handler@{ e, typing ->
            val s = latest.value
            if (s.phase != Phase.SignedIn || e.action != KeyEvent.ACTION_DOWN) return@handler false
            val ctrl = e.isCtrlPressed || e.isMetaPressed
            val pageOpen = s.tab == com.notivelo.app.data.Tab.Notes && s.pageId != null && s.page?.pageId == s.pageId && s.search == null
            val editing = s.page?.editing != null
            val key = ShellKeys.resolve(e.keyCode, ctrl, e.isShiftPressed, e.isAltPressed, editing, pageOpen, linkKey = editing && com.notivelo.app.edit.EditorFocus.linkKeyWanted())
            if (key == null) {
                val u = e.unicodeChar
                // The web's overlayOpen(): the palette, the quick add, a task's detail, the shortcuts overlay (dialogs get their own keys).
                val blocked = s.search != null || s.quickAdd != null || s.taskDetailId != null || ui.shortcutsOpen
                if (ctrl || e.isAltPressed || u == 0 || e.repeatCount > 0 || blocked || s.page?.editing != null || typing()) {
                    if (!KeyEvent.isModifierKey(e.keyCode)) plain.reset()
                    return@handler false
                }
                val id = plain.resolve(u.toChar(), e.isShiftPressed, e.eventTime) ?: return@handler false
                if (id == PlainKeys.NEW_PAGE) newPage(s, actions) else PaletteCommands.all.firstOrNull { it.id == id }?.run(PaletteContext(actions, ui))
                return@handler true
            }
            if (key == ShellKey.Undo || key == ShellKey.Redo) {
                // A text field has its own undo; an overlay keeps the keys.
                if (typing() || s.search != null || s.quickAdd != null || s.taskDetailId != null || ui.shortcutsOpen) return@handler false
                val redo = key == ShellKey.Redo
                when {
                    pageOpen -> if (redo) actions.redoPage() else actions.undoPage()
                    s.tab == com.notivelo.app.data.Tab.Tasks -> if (redo) actions.redoTasks() else actions.undoTasks()
                    else -> return@handler false
                }
                return@handler true
            }
            when (key) {
                ShellKey.Undo, ShellKey.Redo -> {}
                ShellKey.Palette -> if (s.search != null) actions.closeSearch() else actions.openSearch()
                ShellKey.Shortcuts -> ui.shortcutsOpen = !ui.shortcutsOpen
                ShellKey.ToggleSidebar -> ui.toggleSidebar()
                ShellKey.ToggleRibbon -> ui.collapseRibbon(!ui.ribbonCollapsed)
                ShellKey.NextRegion -> ui.regions.cycle(1)
                ShellKey.PreviousRegion -> ui.regions.cycle(-1)
                ShellKey.FindInPage -> com.notivelo.app.ui.page.PageFind.show()
                ShellKey.Print -> s.pageId?.let { actions.pages.printNode(com.notivelo.app.ui.pages.NodeKind.Page, it, true) }
                ShellKey.FindNext -> com.notivelo.app.ui.page.PageFind.step(1)
                ShellKey.FindPrevious -> com.notivelo.app.ui.page.PageFind.step(-1)
            }
            true
        }
        onDispose { ShellKeyDispatcher.handler = null }
    }
}

/** `n`: a page in the open page's section (else the selected one, else the first), as the web's `newPage`; not in a notebook you only view. */
private fun newPage(s: AppState, actions: ShellActions) {
    val tree = s.tree ?: return
    val section = tree.pages.firstOrNull { it.id == s.pageId }?.sectionId ?: s.sectionId ?: tree.sections.firstOrNull()?.id ?: return
    if (!s.canEdit(tree.sections.firstOrNull { it.id == section }?.notebookId)) return
    actions.pages.newPage(section)
}
