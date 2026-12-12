package com.notivelo.app.tasks

import com.notivelo.core.Task
import com.notivelo.core.TaskDetail
import com.notivelo.core.TaskTeam
import java.time.LocalDate

/** Task records for the calendar and task view tests. "Today" is Saturday 21 November 2026. */
object TaskFixtures {
    val today: LocalDate = LocalDate.of(2026, 11, 21)

    fun day(offset: Int) = today.plusDays(offset.toLong()).toString()

    fun task(
        id: String,
        due: Int? = null,
        priority: Int = 4,
        assignee: String? = "me",
        done: Boolean = false,
        tags: List<String> = emptyList(),
        page: String? = null,
        title: String = id,
        time: String? = null,
        created: String = "2026-11-20T00:00:00Z",
        completedAt: String? = null,
        locked: Boolean = false,
        assignedBy: String? = null,
    ) = Task(
        id = id, workspaceId = "w", title = title, description = "", done = done, priority = priority.toUByte(),
        dueDate = due?.let(::day), dueTime = time, assigneeId = assignee, pageId = page, parentId = null, tagIds = tags,
        checklistDone = null, checklistTotal = null, completedAt = completedAt, createdAt = created,
        updatedAt = created, locked = locked, assignedBy = assignedBy,
    )

    fun detail(t: Task, team: String? = null, createdBy: String = "me") = TaskDetail(
        id = t.id, workspaceId = t.workspaceId, title = t.title, description = t.description, done = t.done, priority = t.priority,
        dueDate = t.dueDate, dueTime = t.dueTime, recurrence = null, reminderAt = null, assigneeId = t.assigneeId, assignedBy = t.assignedBy,
        createdBy = createdBy, completedBy = null, pageId = t.pageId, parentId = t.parentId, teamId = team, tagIds = t.tagIds,
        checklistDone = t.checklistDone, checklistTotal = t.checklistTotal, completedAt = t.completedAt, createdAt = t.createdAt,
        updatedAt = t.updatedAt, locked = t.locked,
    )

    fun team(id: String, parent: String? = null, name: String = id) = TaskTeam(id = id, name = name, color = "#0ea5e9", parentId = parent, memberIds = emptyList())
}
