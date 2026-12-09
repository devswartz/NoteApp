package com.notivelo.app.ui.tasks

import com.notivelo.app.data.TaskList

/**
 * A saved view's stored query, read: the view it starts from, its setup, the workspace chips it remembers (null: it follows the
 * current chips) and the row density it was saved with (null: the device's).
 */
data class SavedSetup(val base: TaskList, val view: TaskView, val workspaces: Set<String>? = null, val density: String? = null)

/*
 * Saved views (`savedViewsCore.ts`, `viewSetup.ts`, the server's `/workspaces/:id/task-views`): a view is a name and a query, the JSON
 * object `{"base": "my", "layout": "list", "filters": {...}, "sort": "...", "group": "...", "showCompleted": false}` the web stores
 * (`taskViews.ts` Filters; `filters.workspaces` only when "Remember workspaces" was ticked). Unknown fields are dropped and bad values
 * defaulted when reading (`normalizeFilters`); views saved before bases existed are All tasks, their Status "All" becomes the
 * Completed toggle, and a view saved before Status existed reads as Open, or Completed when it was made from the old Completed view.
 */
object ViewQuery {
    fun encode(v: TaskView, base: TaskList = TaskList.All, workspaces: Set<String>? = null, density: String? = null): String {
        fun pick(values: Collection<String>, not: Boolean) = Json.obj("values" to Json.arr(values.sorted().map { Json.str(it) }), "not" to if (not) "true" else "false")
        val n = v.negated
        val fields = mutableListOf(
            "q" to Json.str(v.q),
            "assignee" to pick(v.assignee, FilterKind.Assignee in n),
            "assignedBy" to pick(v.assignedBy, FilterKind.AssignedBy in n),
            "priority" to pick(v.priority.map { it.toString() }, FilterKind.Priority in n),
            "due" to Json.str(v.due.key),
            "source" to pick(v.source, FilterKind.Source in n),
            "notebookId" to pick(v.notebooks, FilterKind.Notebook in n),
            "sectionId" to pick(v.sections, FilterKind.Section in n),
            "pageId" to pick(v.pages, false),
            "teamId" to pick(v.teams, FilterKind.Team in n),
            "includeSubteams" to if (v.includeSubteams) "true" else "false",
            "tagsAny" to Json.arr(v.tags.sorted().map { Json.str(it) }),
            "tagsNone" to Json.arr(v.noTags.sorted().map { Json.str(it) }),
            "status" to Json.str(v.status.key),
        )
        if (workspaces != null) fields += "workspaces" to Json.arr(workspaces.sorted().map { Json.str(it) })
        val root = mutableListOf(
            "base" to Json.str(base.key),
            "layout" to Json.str("list"),
            "filters" to Json.obj(*fields.toTypedArray()),
            "sort" to Json.str(v.sort.key),
            "group" to Json.str(v.group.key),
            "showCompleted" to if (v.showCompleted) "true" else "false",
        )
        if (density != null) root += "density" to Json.str(density)
        return Json.obj(*root.toTypedArray())
    }

    /** A stored query read back (see [SavedSetup]); text that is not a query reads as plain All tasks. */
    fun read(json: String): SavedSetup {
        val root = Json.parse(json) as? Map<*, *> ?: return SavedSetup(TaskList.All, TaskView())
        val f = root["filters"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val negated = mutableSetOf<FilterKind>()
        fun strings(x: Any?): Set<String> = (x as? List<*>)?.filterIsInstance<String>()?.filter { it.length <= 200 }?.take(50)?.toSet() ?: emptySet()
        fun pick(key: String, kind: FilterKind, allowed: Set<String>? = null): Set<String> {
            val raw = f[key]
            val values: Set<String> = when (raw) {
                is String -> if (raw == "any" || raw.length > 200) emptySet() else setOf(raw)
                is Map<*, *> -> strings(raw["values"]).also { if (raw["not"] == true && it.isNotEmpty() && kind.negatable) negated += kind }
                else -> emptySet()
            }
            val kept = if (allowed != null) values.filter { it in allowed }.toSet() else values
            if (kept.isEmpty()) negated -= kind
            return kept
        }
        val base = TaskList.entries.firstOrNull { it.key == root["base"] } ?: TaskList.All
        val assignee = pick("assignee", FilterKind.Assignee)
        val assignedBy = pick("assignedBy", FilterKind.AssignedBy)
        val priority = pick("priority", FilterKind.Priority, setOf("1", "2", "3", "4")).map { it.toInt() }.toSet()
        val source = pick("source", FilterKind.Source, setOf("notes", "standalone"))
        val notebooks = pick("notebookId", FilterKind.Notebook)
        val sections = pick("sectionId", FilterKind.Section)
        val pages = pick("pageId", FilterKind.Page)
        val teams = pick("teamId", FilterKind.Team)
        val statusRaw = f["status"] as? String
        val completed = listOf(root["view"], root["base"], root["from"], f["view"], f["base"], f["from"]).any { it == "completed" }
        var status = TaskStatusFilter.entries.firstOrNull { it.key == statusRaw } ?: if (completed) TaskStatusFilter.Done else TaskStatusFilter.Open
        var showCompleted = root["showCompleted"] == true
        if (status == TaskStatusFilter.Any) {
            status = TaskStatusFilter.Open
            showCompleted = true
        }
        val group = TaskGrouping.entries.firstOrNull { it.key == root["group"] }
            ?: if (root["group"] == null && base != TaskList.All) TaskViews.defaults(base).group else TaskGrouping.None
        val view = TaskView(
            status = status,
            assignee = assignee,
            assignedBy = assignedBy,
            tags = strings(f["tagsAny"]),
            noTags = strings(f["tagsNone"]),
            teams = teams,
            priority = priority,
            due = TaskDueFilter.entries.firstOrNull { it.key == f["due"] } ?: TaskDueFilter.Any,
            source = source,
            notebooks = notebooks,
            sections = sections,
            pages = pages,
            includeSubteams = f["includeSubteams"] as? Boolean ?: true,
            negated = negated,
            q = (f["q"] as? String)?.takeIf { it.length <= 200 } ?: "",
            sort = TaskSort.entries.firstOrNull { it.key == root["sort"] } ?: TaskSort.Due,
            group = group,
            showCompleted = showCompleted,
        )
        val workspaces = (f["workspaces"] as? List<*>)?.filterIsInstance<String>()?.toSet()
        val density = (root["density"] as? String)?.takeIf { it == "compact" || it == "comfortable" }
        return SavedSetup(base, view, workspaces, density)
    }

    /** The setup a query describes. */
    fun decode(json: String): TaskView = read(json).view

    /** Same conditions, search, sort, group and Completed (value order doesn't matter). */
    fun same(a: TaskView, b: TaskView): Boolean = a == b

    /** All tasks with nothing set: not worth saving. */
    fun isPlain(v: TaskView): Boolean = same(v, TaskView())
}

/** A small JSON reader and writer for the view queries (the app has no JSON library; org.json is a stub in the JVM tests). */
object Json {
    fun str(s: String): String = buildString {
        append('"')
        for (c in s) {
            when (c) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (c < ' ') append("\\u" + c.code.toString(16).padStart(4, '0')) else append(c)
            }
        }
        append('"')
    }

    fun arr(items: List<String>): String = items.joinToString(",", "[", "]")
    fun obj(vararg fields: Pair<String, String>): String = fields.joinToString(",", "{", "}") { (k, v) -> str(k) + ":" + v }

    /** Objects as maps, arrays as lists, strings, numbers as Double, booleans, null; null for text that is not JSON. */
    fun parse(text: String): Any? = try {
        val r = Reader(text)
        val v = r.value()
        r.ws()
        if (r.i != text.length) null else v
    } catch (e: Exception) {
        null
    }

    private class Reader(val s: String) {
        var i = 0

        fun ws() {
            while (i < s.length && s[i].isWhitespace()) i++
        }

        fun value(): Any? {
            ws()
            return when (val c = s[i]) {
                '{' -> obj()
                '[' -> arr()
                '"' -> string()
                't' -> word("true", true)
                'f' -> word("false", false)
                'n' -> word("null", null)
                else -> if (c == '-' || c.isDigit()) number() else error("bad JSON at $i")
            }
        }

        private fun word(w: String, v: Any?): Any? {
            check(s.startsWith(w, i))
            i += w.length
            return v
        }

        private fun number(): Double {
            val start = i
            while (i < s.length && (s[i].isDigit() || s[i] in "+-.eE")) i++
            return s.substring(start, i).toDouble()
        }

        private fun string(): String {
            i++
            val b = StringBuilder()
            while (s[i] != '"') {
                val c = s[i++]
                if (c != '\\') {
                    b.append(c)
                    continue
                }
                when (val e = s[i++]) {
                    'n' -> b.append('\n')
                    'r' -> b.append('\r')
                    't' -> b.append('\t')
                    'b' -> b.append('\b')
                    'f' -> b.append('\u000C')
                    'u' -> {
                        b.append(s.substring(i, i + 4).toInt(16).toChar())
                        i += 4
                    }
                    else -> b.append(e)
                }
            }
            i++
            return b.toString()
        }

        private fun arr(): List<Any?> {
            i++
            val out = mutableListOf<Any?>()
            ws()
            if (s[i] == ']') {
                i++
                return out
            }
            while (true) {
                out += value()
                ws()
                if (s[i++] == ']') return out
            }
        }

        private fun obj(): Map<String, Any?> {
            i++
            val out = LinkedHashMap<String, Any?>()
            ws()
            if (s[i] == '}') {
                i++
                return out
            }
            while (true) {
                ws()
                val k = string()
                ws()
                check(s[i++] == ':')
                out[k] = value()
                ws()
                if (s[i++] == '}') return out
            }
        }
    }
}
