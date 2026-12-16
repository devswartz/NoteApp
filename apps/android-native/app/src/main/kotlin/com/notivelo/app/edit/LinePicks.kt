package com.notivelo.app.edit

import android.view.KeyEvent

/** What a key does while lines are picked (the web's linePicks keys). */
enum class PickOp { Copy, Cut, Delete, Indent, Outdent, Up, Down, Clear }

/**
 * Picked lines (Word-style multi-selection, the web's `linePicks.ts`): with a hardware keyboard, Ctrl-tap (Cmd on some
 * keyboards) picks or unpicks a line and keeps the earlier ones; a plain tap drops them. The picks draw as the accent at
 * 28 % (LOOK 4.5.5); these keys act on them, other keys go to the engine as usual.
 */
object LinePicks {
    fun keyOp(code: Int, ctrl: Boolean, alt: Boolean, shift: Boolean): PickOp? = when {
        ctrl && !alt && code == KeyEvent.KEYCODE_C -> PickOp.Copy
        ctrl && !alt && code == KeyEvent.KEYCODE_X -> PickOp.Cut
        ctrl || alt && !shift -> null
        alt && code == KeyEvent.KEYCODE_DPAD_UP -> PickOp.Up
        alt && code == KeyEvent.KEYCODE_DPAD_DOWN -> PickOp.Down
        alt -> null
        code == KeyEvent.KEYCODE_DEL || code == KeyEvent.KEYCODE_FORWARD_DEL -> PickOp.Delete
        code == KeyEvent.KEYCODE_TAB -> if (shift) PickOp.Outdent else PickOp.Indent
        code == KeyEvent.KEYCODE_ESCAPE -> PickOp.Clear
        else -> null
    }

    /** Ctrl or Meta held on a touch (a hardware keyboard's modifier). */
    fun pickGesture(metaState: Int): Boolean = (metaState and (KeyEvent.META_CTRL_ON or KeyEvent.META_META_ON)) != 0

    /** Run [op] on [e]; the clipboard text for Copy and Cut goes to [clip]. */
    fun run(e: TextEngine, op: PickOp, clip: (com.notivelo.core.ClipboardData) -> Unit): Boolean {
        when (op) {
            PickOp.Copy, PickOp.Cut -> {
                val data = if (op == PickOp.Copy) e.pickCopy() else e.pickCut()
                if (data.text.isEmpty() && data.html.isEmpty()) return false
                clip(data)
            }
            PickOp.Delete -> return e.pickDelete()
            PickOp.Indent -> e.pickIndent()
            PickOp.Outdent -> e.pickOutdent()
            PickOp.Up -> e.pickMove(true)
            PickOp.Down -> e.pickMove(false)
            PickOp.Clear -> e.pickClear(true)
        }
        // Tab and the moves are taken even when nothing could move (focus stays, as the web).
        return true
    }
}
