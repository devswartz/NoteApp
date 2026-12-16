package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.foundation.focusable
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import com.notivelo.app.data.ShellActions
import com.notivelo.app.edit.BoxClipboard
import com.notivelo.app.edit.EditorFocus
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.ui.tappable
import com.notivelo.core.PageBox

/** An open context menu: on a box ([boxId]; [x], [y] px in the box) or on empty canvas ([pageX], [pageY] page px; [x], [y] px in the viewport). */
sealed class BoxMenu {
    data class OnBox(val boxId: String, val x: Int, val y: Int) : BoxMenu()
    data class OnCanvas(val pageX: Double, val pageY: Double, val x: Int, val y: Int) : BoxMenu()
}

/**
 * Selected boxes on the open page (the web's box selection, `menu-text-box.png`): a long press on a box selects it (alone, unless
 * it is already selected) and opens its menu (Cut, Copy, Duplicate, Delete); while boxes are selected a tap on another box adds or
 * removes it, a tap on empty canvas clears; a long press on empty canvas opens Paste / New text box here. The page's own default
 * box (a document page's text, not a real box) cannot be selected. Hardware keys on the selection: [boxSelectionKeys]. Compose state; the rules are plain, for the tests.
 */
class BoxSelection {
    var ids by mutableStateOf<List<String>>(emptyList())
        private set
    var menu by mutableStateOf<BoxMenu?>(null)
        private set

    val active: Boolean get() = ids.isNotEmpty() || menu != null

    fun isSelected(id: String): Boolean = id in ids

    fun longPressBox(id: String, x: Int, y: Int) {
        if (!selectable(id)) return
        if (id !in ids) ids = listOf(id)
        menu = BoxMenu.OnBox(id, x, y)
    }

    /** A tap on a box: true when the selection took it (boxes are selected), false when the box should be edited as usual. */
    fun tapBox(id: String): Boolean {
        if (ids.isEmpty() && menu == null) return false
        menu = null
        if (!selectable(id)) return true
        ids = if (id in ids) ids - id else ids + id
        return true
    }

    fun longPressCanvas(pageX: Double, pageY: Double, x: Int, y: Int) {
        ids = emptyList()
        menu = BoxMenu.OnCanvas(pageX, pageY, x, y)
    }

    fun closeMenu() {
        menu = null
    }

    /** Only [id] selected (Tab to the next box, the box after a deleted one). */
    fun selectOnly(id: String) {
        if (!selectable(id)) return
        ids = listOf(id)
        menu = null
    }

    fun clear() {
        ids = emptyList()
        menu = null
    }

    /** The page changed: forget boxes that are gone. */
    fun keepOnly(existing: Set<String>) {
        val kept = ids.filter { it in existing }
        if (kept.size != ids.size) ids = kept
        val m = menu
        if (m is BoxMenu.OnBox && m.boxId !in existing) menu = null
    }

    companion object {
        fun selectable(id: String): Boolean = id != "default"

        /**
         * A hardware key while boxes are selected (the web's canvas shortcuts): Ctrl+X / C / V / D, Delete or Backspace, Escape;
         * Enter edits the box, Tab and Shift+Tab select the next or previous box, the arrows nudge it (Mac audit #25).
         * [keyCode] is Android's `KeyEvent.KEYCODE_*`; null when the key is not one of them (or Paste with nothing copied).
         */
        fun keyAction(keyCode: Int, ctrl: Boolean, hasSelection: Boolean, canPaste: Boolean, shift: Boolean = false): BoxKey? = when {
            keyCode == android.view.KeyEvent.KEYCODE_ESCAPE -> BoxKey.Clear
            ctrl && keyCode == android.view.KeyEvent.KEYCODE_V -> if (canPaste) BoxKey.Paste else null
            !hasSelection -> null
            ctrl && keyCode == android.view.KeyEvent.KEYCODE_X -> BoxKey.Cut
            ctrl && keyCode == android.view.KeyEvent.KEYCODE_C -> BoxKey.Copy
            ctrl && keyCode == android.view.KeyEvent.KEYCODE_D -> BoxKey.Duplicate
            ctrl -> null
            keyCode == android.view.KeyEvent.KEYCODE_FORWARD_DEL || keyCode == android.view.KeyEvent.KEYCODE_DEL -> BoxKey.Delete
            keyCode == android.view.KeyEvent.KEYCODE_ENTER || keyCode == android.view.KeyEvent.KEYCODE_NUMPAD_ENTER -> if (shift) null else BoxKey.Edit
            keyCode == android.view.KeyEvent.KEYCODE_TAB -> if (shift) BoxKey.Previous else BoxKey.Next
            keyCode == android.view.KeyEvent.KEYCODE_DPAD_LEFT -> BoxKey.NudgeLeft
            keyCode == android.view.KeyEvent.KEYCODE_DPAD_RIGHT -> BoxKey.NudgeRight
            keyCode == android.view.KeyEvent.KEYCODE_DPAD_UP -> BoxKey.NudgeUp
            keyCode == android.view.KeyEvent.KEYCODE_DPAD_DOWN -> BoxKey.NudgeDown
            else -> null
        }

        /** The boxes in reading order: top to bottom, then left to right (the page's own default box is not one). */
        fun readingOrder(boxes: List<PageBox>): List<String> =
            boxes.filter { selectable(it.id) }.sortedWith(compareBy<PageBox>({ it.y }, { it.x })).map { it.id }

        /** The box after (or, [back], before) [id] in reading order; null at either end. */
        fun adjacent(boxes: List<PageBox>, id: String, back: Boolean): String? {
            val order = readingOrder(boxes)
            val i = order.indexOf(id)
            if (i < 0) return null
            return order.getOrNull(if (back) i - 1 else i + 1)
        }

        /** The box to select after [gone] are deleted (the web: the next one, else the previous one); null when none is left. */
        fun afterDelete(boxes: List<PageBox>, gone: List<String>): String? {
            val order = readingOrder(boxes)
            val last = order.indexOfLast { it in gone }
            if (last < 0) return null
            order.drop(last + 1).firstOrNull { it !in gone }?.let { return it }
            return order.take(last).lastOrNull { it !in gone }
        }

        /**
         * Where an arrow key moves a box (the web's nudge): 10 px, 1 with Shift; on a ruled page up and down go a whole rule line.
         * Null for a key that is not a nudge.
         */
        fun nudged(b: PageBox, key: BoxKey?, fine: Boolean, ruled: Boolean): Pair<Double, Double>? {
            val step = if (fine) 1.0 else 10.0
            val vstep = if (ruled) BoxGeom.RULE_UNIT else step
            val (dx, dy) = when (key) {
                BoxKey.NudgeLeft -> -step to 0.0
                BoxKey.NudgeRight -> step to 0.0
                BoxKey.NudgeUp -> 0.0 to -vstep
                BoxKey.NudgeDown -> 0.0 to vstep
                else -> return null
            }
            return BoxGeom.moved(b.x, b.y, dx, dy, ruled)
        }
    }
}

/** What a hardware key does to the selected boxes ([BoxSelection.keyAction]). */
enum class BoxKey { Cut, Copy, Paste, Duplicate, Delete, Clear, Edit, Next, Previous, NudgeLeft, NudgeRight, NudgeUp, NudgeDown }

/**
 * Hardware keys on the page while boxes are selected: the canvas takes focus when a selection starts (no box is being edited
 * then; a box being edited keeps its own keys) and runs [BoxSelection.keyAction] through the same calls as the box menu. Copy keeps the selection; Paste lands nudged from the copied boxes.
 */
@Composable
fun Modifier.boxSelectionKeys(sel: BoxSelection?, actions: ShellActions, boxes: List<PageBox> = emptyList(), ruled: Boolean = false): Modifier {
    if (sel == null) return this
    val focus = remember { FocusRequester() }
    // Only the canvas itself (not a box being edited inside it) answers: Ctrl+V in a box pastes text there.
    val focused = remember { mutableStateOf(false) }
    val selecting = sel.ids.isNotEmpty()
    val boxesNow by rememberUpdatedState(boxes)
    val ruledNow by rememberUpdatedState(ruled)
    LaunchedEffect(selecting) { if (selecting) runCatching { focus.requestFocus() } }
    return this
        .focusRequester(focus)
        .onFocusChanged { focused.value = it.isFocused }
        .onPreviewKeyEvent { e ->
            if (!focused.value || e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
            val ids = sel.ids
            val key = BoxSelection.keyAction(e.nativeKeyEvent.keyCode, e.isCtrlPressed || e.isMetaPressed, ids.isNotEmpty(), BoxClipboard.canPaste, e.isShiftPressed)
            when (key) {
                BoxKey.Cut -> { actions.copyBoxes(ids, true); sel.clear() }
                BoxKey.Copy -> actions.copyBoxes(ids, false)
                BoxKey.Paste -> { actions.pasteBoxes(null, null); sel.clear() }
                BoxKey.Duplicate -> { actions.duplicateBoxes(ids); sel.clear() }
                BoxKey.Delete -> {
                    // The web selects the next box (else the previous one) after a delete (Mac audit #84).
                    val next = BoxSelection.afterDelete(boxesNow, ids)
                    actions.deleteBoxes(ids)
                    if (next != null) sel.selectOnly(next) else sel.clear()
                }
                BoxKey.Clear -> { if (!sel.active) return@onPreviewKeyEvent false; sel.clear() }
                BoxKey.Edit -> {
                    // Enter edits the selected box again (Mac audit #25).
                    val id = ids.last()
                    sel.clear()
                    actions.startEditing(id)
                }
                BoxKey.Next, BoxKey.Previous -> BoxSelection.adjacent(boxesNow, ids.last(), key == BoxKey.Previous)?.let { sel.selectOnly(it) }
                BoxKey.NudgeLeft, BoxKey.NudgeRight, BoxKey.NudgeUp, BoxKey.NudgeDown -> {
                    for (id in ids) {
                        val b = boxesNow.firstOrNull { it.id == id } ?: continue
                        val (x, y) = BoxSelection.nudged(b, key, e.isShiftPressed, ruledNow) ?: continue
                        if (x != b.x || y != b.y) actions.moveBox(id, x, y)
                    }
                }
                null -> return@onPreviewKeyEvent false
            }
            true
        }
        .focusable()
}

/** The page's box selection (null outside a page). */
val LocalBoxSelection = compositionLocalOf<BoxSelection?> { null }

/** One menu row (LOOK.md 4.9): 32 high, padding 0 10, radius 6, gap 10; icon column 18 (icons 15 muted, danger in `--danger`); hint 12 muted. */
@Composable
internal fun MenuRow(title: String, icon: Int, p: Palette, hint: String?, danger: Boolean, enabled: Boolean, tag: String, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .height(32.dp)
            .alpha(if (enabled) 1f else 0.4f)
            .then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = 10.dp)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.width(18.dp), contentAlignment = Alignment.Center) { LIcon(icon, 15.dp, if (danger) p.danger else p.textMuted) }
        WText(title, 14f, if (danger) p.danger else p.text, Modifier.weight(1f))
        if (hint != null) WText(hint, 12f, p.textMuted)
    }
}

@Composable
internal fun MenuCard(p: Palette, tag: String = "box-menu", content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Column(
        Modifier
            .width(220.dp)
            .shadow(16.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .padding(6.dp)
            .testTag(tag),
    ) { content() }
}

/** The box menu: Cut, Copy, Duplicate | Delete; phones (no canvas to long-press) also Paste when boxes are copied. */
@Composable
fun BoxMenuCard(sel: BoxSelection, actions: ShellActions, p: Palette, phone: Boolean) {
    MenuCard(p) {
        val ids = sel.ids
        MenuRow("Cut", Ic.scissors, p, "Ctrl+X", false, true, "box-cut") { actions.copyBoxes(ids, true); sel.clear() }
        MenuRow("Copy", Ic.copy, p, "Ctrl+C", false, true, "box-copy") { actions.copyBoxes(ids, false); sel.clear() }
        MenuRow("Duplicate", Ic.copyPlus, p, null, false, true, "box-duplicate") { actions.duplicateBoxes(ids); sel.clear() }
        if (phone) {
            MenuRow("Paste", Ic.clipboardPaste, p, "Ctrl+V", false, BoxClipboard.canPaste, "box-paste") { actions.pasteBoxes(null, null); sel.clear() }
        }
        Box(Modifier.padding(vertical = 6.dp).fillMaxWidth().height(1.dp).background(p.border))
        MenuRow("Delete", Ic.trash, p, null, true, true, "box-delete") { actions.deleteBoxes(ids); sel.clear() }
    }
}

/**
 * The empty-canvas menu: Paste (copied boxes land where pressed; text, rich text or a picture on the clipboard goes into a new box
 * there, Mac audit #28; dimmed with nothing to paste), New text box here.
 */
@Composable
fun CanvasMenuCard(menu: BoxMenu.OnCanvas, sel: BoxSelection, actions: ShellActions, p: Palette) {
    val context = LocalContext.current
    // The clipboard's description only (reading it does not count as reading the clipboard).
    val other = remember(menu) {
        val cm = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? android.content.ClipboardManager
        val d = try { cm?.primaryClipDescription } catch (e: Exception) { null }
        d != null && (d.hasMimeType("text/*") || d.hasMimeType("image/*"))
    }
    MenuCard(p) {
        MenuRow("Paste", Ic.clipboardPaste, p, "Ctrl+V", false, BoxClipboard.canPaste || other, "canvas-paste") {
            if (BoxClipboard.canPaste) {
                actions.pasteBoxes(menu.pageX, menu.pageY)
            } else {
                EditorFocus.pasteWhenOpened()
                actions.createBox(menu.pageX, menu.pageY)
            }
            sel.clear()
        }
        MenuRow("New text box here", Ic.plus, p, null, false, true, "canvas-new-box") {
            sel.clear()
            actions.createBox(menu.pageX, menu.pageY)
        }
    }
}

/** A context menu popup at ([x], [y]) px of its parent, kept on screen; it does not take focus. */
@Composable
fun ContextPopup(x: Int, y: Int, onDismiss: () -> Unit, content: @Composable () -> Unit) {
    Popup(offset = IntOffset(x, y), onDismissRequest = onDismiss, properties = PopupProperties(focusable = false)) {
        content()
    }
}
