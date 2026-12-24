package com.notivelo.app.ui.page

import com.notivelo.core.ContentNode
import com.notivelo.core.NodeKind

/** "Show completed tasks" off for a page: a completed task line is hidden with everything under it, unless an open task is
 *  somewhere under it: an open task is never hidden (the web's hideDoneTasks.ts, the same on every app). */
internal object HiddenTasks {
    /** Is the task line [n] hidden? [done]: a task's state, null when it isn't known here (never a reason to hide or keep). */
    fun hides(n: ContentNode, done: (String) -> Boolean?): Boolean =
        n.kind == NodeKind.TaskRef && done(n.str("taskId").orEmpty()) == true && !openUnder(n.children, done)

    /** The completed tasks hidden in [nodes]. */
    fun of(nodes: List<ContentNode>, done: (String) -> Boolean?): Set<String> {
        val out = HashSet<String>()
        fun walk(list: List<ContentNode>) {
            for (n in list) if (hides(n, done)) out += n.str("taskId").orEmpty() else walk(n.children)
        }
        walk(nodes)
        return out
    }

    private fun openUnder(nodes: List<ContentNode>, done: (String) -> Boolean?): Boolean =
        nodes.any { (it.kind == NodeKind.TaskRef && done(it.str("taskId").orEmpty()) == false) || openUnder(it.children, done) }
}
