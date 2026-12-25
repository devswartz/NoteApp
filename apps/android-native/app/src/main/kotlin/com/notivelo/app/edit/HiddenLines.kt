package com.notivelo.app.edit

import com.notivelo.core.ViewLine

/**
 * "Show completed tasks" off, in the box being edited: which of its lines are hidden. A completed task's line goes with
 * everything under it, unless an open task is somewhere under it: an open task is never hidden (the web's
 * hideDoneTasks.ts; `ui/page/HiddenTasks` is the same rule for a box that isn't being edited).
 */
internal object HiddenLines {
    /** [hidden]: per line; [tasks]: the hidden completed tasks, for the engine (`TextEngine.setHiddenTasks`). */
    class Result(val hidden: BooleanArray, val tasks: List<String>)

    /** [done]: a task's state, null when it isn't known here (never a reason to hide or keep). */
    fun of(lines: List<ViewLine>, done: (String) -> Boolean?): Result {
        val hidden = BooleanArray(lines.size)
        val tasks = ArrayList<String>()
        val depths = IntArray(lines.size) { i -> lines[i].containers.count { it == "taskRef" } }
        var i = 0
        while (i < lines.size) {
            val id = lines[i].taskId
            if (lines[i].kind != "taskRef" || id == null || done(id) != true) {
                i++
                continue
            }
            var end = i + 1
            var open = false
            while (end < lines.size && depths[end] > depths[i]) {
                val under = lines[end].taskId
                if (lines[end].kind == "taskRef" && under != null && done(under) == false) open = true
                end++
            }
            if (open) {
                i++
                continue
            }
            tasks += id
            while (i < end) hidden[i++] = true
        }
        return Result(hidden, tasks)
    }
}
