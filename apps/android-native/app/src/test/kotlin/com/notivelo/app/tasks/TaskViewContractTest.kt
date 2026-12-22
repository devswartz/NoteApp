package com.notivelo.app.tasks

import com.notivelo.app.data.TaskBuckets
import com.notivelo.app.data.TaskList
import com.notivelo.app.data.TaskModelRules
import com.notivelo.app.ui.tasks.ManualOrder
import com.notivelo.app.ui.tasks.Productivity
import com.notivelo.app.ui.tasks.TaskBlock
import com.notivelo.app.ui.tasks.TaskContext
import com.notivelo.app.ui.tasks.TaskGrouping
import com.notivelo.app.ui.tasks.TaskSort
import com.notivelo.app.ui.tasks.TaskStatusFilter
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.app.ui.tasks.ViewQuery
import com.notivelo.core.Notebook
import com.notivelo.core.PageMeta
import com.notivelo.core.Section
import com.notivelo.core.Task
import com.notivelo.core.TaskDetail
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam
import com.notivelo.core.Tree
import com.notivelo.core.WorkspaceMember
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** The shared task-view cases (tests/contracts/task-views.json, see its README): this app must list, group, order and count as the web does. */
class TaskViewContractTest {
    private val file = JSONObject(checkNotNull(javaClass.classLoader!!.getResourceAsStream("task-views.json")).use { it.readBytes().decodeToString() })
    private val world = file.getJSONObject("world")
    private val me = world.getString("me")

    @Test
    fun `lists tasks as the web does`() {
        val wrong = mutableListOf<String>()
        var ran = 0
        for (c in objects(file.getJSONArray("cases"))) {
            if (c.has("undecided")) continue // the web's and the server's only
            ran++
            val id = c.getString("id")
            val expected = expected(c.getJSONObject("expect"))
            val actual = answer(c)
            val differs = c.optJSONObject("differs")?.has("android") == true
            if (differs && expected == actual) wrong += "$id: Android matches the web now, take \"differs.android\" out"
            if (!differs && expected != actual) wrong += "$id\n  the web:\n${expected.prependIndent("    ")}\n  Android:\n${actual.prependIndent("    ")}"
        }
        assertTrue("no cases", ran > 0)
        assertTrue("${wrong.size} of $ran cases are wrong:\n" + wrong.joinToString("\n"), wrong.isEmpty())
    }

    private fun text(today: String, groups: List<Pair<String, List<String>>>, completed: List<String>?, mine: List<String>, counts: List<Int>): String =
        (listOf("day $today") + groups.map { (k, ids) -> "$k: " + ids.joinToString() } +
            ("completed " + (completed?.joinToString() ?: "not shown")) + ("mine " + mine.joinToString()) +
            "today %d, upcoming %d, my %d, left %d, done today %d, streak %d".format(*counts.toTypedArray())).joinToString("\n")

    private fun expected(e: JSONObject): String {
        val n = e.getJSONObject("counts")
        return text(
            e.getString("today"), objects(e.getJSONArray("groups")).map { it.getString("key") to strings(it.getJSONArray("ids")) },
            e.optJSONArray("completed")?.let(::strings), strings(e.getJSONArray("mine")),
            listOf("today", "upcoming", "my", "left", "doneToday", "streak").map(n::getInt),
        )
    }

    /** What this app shows for a case, put together as TasksScreen does. */
    private fun answer(c: JSONObject): String {
        val zone = ZoneId.of(c.getString("zone"))
        val today = Instant.parse(c.getString("now")).atZone(zone).toLocalDate()
        val details = objects(c.getJSONArray("tasks")).map(::detail)
        val tasks = details.map(::row)
        val ctx = context(today, details)
        val query = c.getJSONObject("view")
        val view = ViewQuery.decode(query.toString())
        val list = when (query.optString("base")) { "today" -> TaskList.Today; "upcoming" -> TaskList.Upcoming; "my" -> TaskList.My; else -> TaskList.All }
        val buckets = TaskBuckets(tasks, me, today, zone) { ctx.details[it.id]?.createdBy }
        val shown = TaskBuckets(view.filter(tasks, ctx), me, today, zone) { ctx.details[it.id]?.createdBy }
        val blocks = when {
            list == TaskList.All -> if (view.status == TaskStatusFilter.Done) emptyList() else TaskView.grouped(view.filter(tasks.filter { !it.done }, ctx, includeSearch = true), view.group, view.sort, ctx, view.order)
            list == TaskList.My && query.has("group") -> TaskView.grouped(shown.list(TaskList.My), view.group, TaskSort.Due, ctx)
            else -> TaskView.fromGroups(shown.groups(list)).let { all -> if (view.sort == TaskSort.Manual) all.map { it.withTasks(ManualOrder.apply(it.tasks, view.order)) } else all }
        }
        val listed = blocks.flatMap { b -> b.tasks.map { it.id } }.toSet()
        val done = if (list != TaskList.All || view.status == TaskStatusFilter.Open) null
        else view.filter(tasks.filter { it.done }, ctx, includeSearch = true).sortedByDescending { it.completedAt ?: "" }.map { it.id }
        val stats = Productivity.of(tasks, me, today, zone) { ctx.details[it.id]?.completedBy ?: it.assigneeId }
        return text(
            today.toString(), blocks.map { name(it, today) to TaskModelRules.visible(it.tasks, listed).map { t -> t.id } }.filter { it.second.isNotEmpty() },
            done, buckets.list(TaskList.My).map { it.id },
            listOf(buckets.count(TaskList.Today), buckets.count(TaskList.Upcoming), buckets.count(TaskList.My), buckets.list(TaskList.Today).size, stats.doneToday, stats.streak),
        )
    }

    /** The group's name as the cases write it. */
    private fun name(b: TaskBlock, today: LocalDate): String = when {
        b.overdue -> "overdue"
        b.date != null -> b.date!!
        b.key.startsWith("~") || b.key == "No date" -> "none"
        b.key == "all" || b.key.length == 1 -> b.key
        else -> b.title
    }

    private fun objects(a: JSONArray): List<JSONObject> = (0 until a.length()).map(a::getJSONObject)
    private fun strings(a: JSONArray): List<String> = (0 until a.length()).map(a::getString)

    private fun detail(t: JSONObject): TaskDetail {
        val defaults = file.getJSONObject("taskDefaults")
        fun from(k: String) = if (t.has(k)) t else defaults
        fun s(k: String): String? = from(k).let { if (it.isNull(k)) null else it.getString(k) }
        val id = t.getString("id")
        return TaskDetail(
            id = id, workspaceId = s("workspaceId")!!, title = if (t.has("title")) t.getString("title") else id, description = s("description")!!, done = s("status") == "done",
            priority = from("priority").getInt("priority").toUByte(), dueDate = s("dueDate"), dueTime = s("dueTime"), recurrence = null, reminderAt = s("reminderAt"),
            assigneeId = s("assigneeId"), assignedBy = s("assignedBy"), createdBy = s("createdBy")!!, completedBy = s("completedBy"), pageId = s("pageId"), parentId = s("parentId"),
            teamId = s("teamId"), tagIds = strings(from("tagIds").getJSONArray("tagIds")), checklistDone = null, checklistTotal = null, completedAt = s("completedAt"),
            createdAt = s("createdAt")!!, updatedAt = s("createdAt")!!, locked = false,
        )
    }

    private fun row(d: TaskDetail) = Task(
        id = d.id, workspaceId = d.workspaceId, title = d.title, description = d.description, done = d.done, priority = d.priority, dueDate = d.dueDate, dueTime = d.dueTime,
        assigneeId = d.assigneeId, pageId = d.pageId, parentId = d.parentId, tagIds = d.tagIds, checklistDone = null, checklistTotal = null, completedAt = d.completedAt,
        createdAt = d.createdAt, updatedAt = d.updatedAt, locked = d.locked, assignedBy = d.assignedBy,
    )

    private fun context(today: LocalDate, details: List<TaskDetail>): TaskContext {
        fun list(k: String) = objects(world.getJSONArray(k))
        fun JSONObject.parent() = if (isNull("parentId")) null else getString("parentId")
        val tree = Tree(
            notebooks = list("notebooks").map { Notebook(id = it.getString("id"), name = it.getString("name"), color = "", visibility = "", position = 0.0) },
            sections = list("sections").map { Section(id = it.getString("id"), notebookId = it.getString("notebookId"), parentId = it.parent(), name = it.getString("name"), color = "", position = 0.0) },
            pages = list("pages").map { PageMeta(id = it.getString("id"), sectionId = it.getString("sectionId"), title = it.getString("title"), icon = "", position = 0.0, updatedAt = "", locked = false) },
        )
        return TaskContext(
            me = me, today = today, details = details.associateBy { it.id }, tree = tree,
            // The server sends teams by position.
            teams = list("teams").sortedBy { it.getInt("position") }.map { TaskTeam(id = it.getString("id"), name = it.getString("name"), color = "", parentId = it.parent(), memberIds = emptyList()) },
            members = list("members").map { WorkspaceMember(id = it.getString("id"), name = it.getString("name"), email = "", color = "", role = "member") },
            tags = list("tags").map { TaskTag(id = it.getString("id"), name = it.getString("name"), color = "") },
        )
    }
}
