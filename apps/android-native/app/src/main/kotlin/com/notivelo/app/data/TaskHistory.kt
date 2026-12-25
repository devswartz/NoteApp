package com.notivelo.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * One batch task change on Undo/Redo: [back] takes it back, [again] makes it once more (each answers a sentence when it fails; null: it
 * went well). A step's calls run one after another. The same as the Mac's and Windows' `TaskStep` (the web's `taskHistory`).
 */
class TaskStep internal constructor(
    /** The page it was made on ("": off a page, the Tasks views). */
    val scope: String,
    private val back: suspend () -> String?,
    private val again: (suspend () -> String?)?,
    private val failed: (String) -> Unit,
) {
    /** The page counter's number (0 off a page), which orders it among the page's own steps. */
    @Volatile var stamp: Long = 0

    /** It was taken back (and not made again). */
    @Volatile var undone: Boolean = false
        internal set

    /** It can be made again after it is taken back. */
    val redoable: Boolean get() = again != null

    private val lock = Mutex()

    internal suspend fun run(redo: Boolean, history: TaskHistory) = lock.withLock {
        val error = try {
            if (redo) again?.invoke() else back()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            e.message?.takeIf { it.isNotBlank() } ?: "Could not change the tasks."
        }
        if (error != null) {
            history.drop(this)
            failed(error)
        }
    }
}

/** The batch task changes that can be undone and redone, per page and for the Tasks views. */
class TaskHistory {
    private class Stacks(val undo: MutableList<TaskStep> = mutableListOf(), val redo: MutableList<TaskStep> = mutableListOf())

    private val scopes = HashMap<String, Stacks>()

    /** A new change: on top of [scope]'s Undo; nothing there can be made again. */
    @Synchronized
    fun record(scope: String, back: suspend () -> String?, again: (suspend () -> String?)?, failed: (String) -> Unit): TaskStep {
        val step = TaskStep(scope, back, again, failed)
        val s = scopes.getOrPut(scope) { Stacks() }
        s.undo.add(step)
        if (s.undo.size > LIMIT) s.undo.removeAt(0)
        s.redo.clear()
        return step
    }

    /** The step undo (or, [redo], redo) would take. */
    @Synchronized
    fun top(scope: String, redo: Boolean): TaskStep? = scopes[scope]?.let { if (redo) it.redo else it.undo }?.lastOrNull()

    /** Take the top step off one stack, onto the other; the answer runs it. Null: there was none. */
    @Synchronized
    fun step(scope: String, redo: Boolean): (suspend () -> Unit)? {
        val s = scopes[scope] ?: return null
        val from = if (redo) s.redo else s.undo
        val step = from.removeLastOrNull() ?: return null
        if (redo) s.undo.add(step) else if (step.redoable) s.redo.add(step)
        step.undone = !redo
        return { step.run(redo, this) }
    }

    /** A toast's Undo of a step that newer ones have been put on: take it back where it is (it can't be made again). Null: it was taken back already. */
    @Synchronized
    fun takeOut(step: TaskStep): (suspend () -> Unit)? {
        if (step.undone) return null
        drop(step)
        step.undone = true
        return { step.run(false, this) }
    }

    @Synchronized
    fun drop(step: TaskStep) {
        val s = scopes[step.scope] ?: return
        s.undo.remove(step)
        s.redo.remove(step)
    }

    /** A new change on the page: nothing there can be made again. */
    @Synchronized
    fun clearRedo(scope: String) {
        scopes[scope]?.redo?.clear()
    }

    /** The page is no longer open, so its steps go, as its own history does. */
    @Synchronized
    fun forget(scope: String) {
        scopes.remove(scope)
    }

    /** No page is open any more: only the Tasks views' steps stay. */
    @Synchronized
    fun forgetPages() {
        scopes.keys.retainAll { it.isEmpty() }
    }

    companion object {
        const val LIMIT = 100

        /**
         * The task change on a page that undo (or redo) takes before anything of the page's own; null when the page's own step goes.
         * [own]: the number of the page's own next step (the core's `undo_stamp`; null: it has none); [redoStands]: the core's
         * `redo_stands` for a number.
         */
        fun pageStep(history: TaskHistory, scope: String, undo: Boolean, own: Long?, redoStands: (Long) -> Boolean): TaskStep? {
            val step = history.top(scope, !undo) ?: return null
            // A new change on the page since: it can't be made again.
            if (!undo && !redoStands(step.stamp)) {
                history.clearRedo(scope)
                return null
            }
            return if (own != null && own > step.stamp) null else step
        }
    }
}
