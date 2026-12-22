package com.notivelo.app.ui.tasks

import com.notivelo.app.data.TaskList

/*
 * Saved views (`savedViewsCore.ts`, the server's `/workspaces/:id/task-views`): a view is a name and a query, the JSON object
 * `{"base": "...", "filters": {...}, "sort": "...", "group": "...", "showCompleted": false, "order": [...]}` the web stores (`taskViews.ts` Filters). Unknown fields are dropped and bad
 * values defaulted when reading (`normalizeFilters`); a view saved before Status existed reads as Open, or Completed when it
 * was made from the old Completed view (`migrateFilters`).
 */
object ViewQuery {
    private val bases = mapOf("today" to TaskList.Today, "upcoming" to TaskList.Upcoming, "my" to TaskList.My, "team" to TaskList.Team, "all" to TaskList.All)

    /** The list a view was made in and opens on; one saved before views had a base, or with one this app does not know, is of All tasks. */
    fun baseOf(json: String): TaskList = baseOf(Json.parse(json) as? Map<*, *>)

    private fun baseOf(root: Map<*, *>?): TaskList = bases[root?.get("base") as? String] ?: TaskList.All

    /** The view [v] of [list] as the web stores it. */
    fun encode(v: TaskView, list: TaskList): String {
        fun pick(values: Collection<String>, not: Boolean) = Json.obj("values" to Json.arr(values.sorted().map { Json.str(it) }), "not" to if (not) "true" else "false")
        val n = v.negated
        val filters = Json.obj(
            "q" to Json.str(v.q),
            "assignee" to pick(v.assignee, FilterKind.Assignee in n),
            "assignedBy" to pick(v.assignedBy, FilterKind.AssignedBy in n),
            "priority" to pick(v.priority.map { it.toString() }, FilterKind.Priority in n),
            "due" to Json.str(v.due.key),
            "source" to pick(v.source, FilterKind.Source in n),
            "notebookId" to pick(v.notebooks, FilterKind.Notebook in n),
            "sectionId" to pick(v.sections, FilterKind.Section in n),
            "pageId" to pick(v.pages, FilterKind.Page in n),
            "teamId" to pick(v.teams, FilterKind.Team in n),
            "includeSubteams" to if (v.includeSubteams) "true" else "false",
            "tagsAny" to Json.arr(v.tags.sorted().map { Json.str(it) }),
            "tagsNone" to Json.arr(v.noTags.sorted().map { Json.str(it) }),
            "status" to Json.str(v.status.key),
        )
        val base = arrayOf(
            "base" to Json.str(bases.entries.first { it.value == list }.key),
            "filters" to filters,
            "sort" to Json.str(v.sort.key),
            "group" to Json.str(v.group.key),
            "showCompleted" to v.showCompleted.toString(),
        )
        return if (v.order.isEmpty()) Json.obj(*base) else Json.obj(*base, "order" to Json.arr(v.order.take(ManualOrder.MAX).map { Json.str(it) }))
    }

    /**
     * A drop in a saved view: the stored query [json] with sort "manual" and `order` (at most [ManualOrder.MAX] ids); every other field,
     * known or not, is kept as stored. Null when the stored query is not a JSON object.
     */
    fun withOrder(json: String, order: List<String>): String? {
        val root = Json.parse(json) as? Map<*, *> ?: return null
        val out = LinkedHashMap<String, Any?>()
        for ((k, v) in root) if (k is String) out[k] = v
        out["sort"] = TaskSort.Manual.key
        out["order"] = order.take(ManualOrder.MAX)
        return Json.write(out)
    }

    /** The view a query describes (its list is [baseOf]). */
    fun decode(json: String): TaskView {
        val root = Json.parse(json) as? Map<*, *> ?: return TaskView()
        val f = root["filters"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val negated = mutableSetOf<FilterKind>()
        fun strings(x: Any?): Set<String> = (x as? List<*>)?.filterIsInstance<String>()?.filter { it.length <= 200 }?.take(50)?.toSet() ?: emptySet()
        fun pick(key: String, kind: FilterKind, allowed: Set<String>? = null): Set<String> {
            val raw = f[key]
            val values: Set<String> = when (raw) {
                is String -> if (raw == "any" || raw.length > 200) emptySet() else setOf(raw)
                is Map<*, *> -> strings(raw["values"]).also { if (raw["not"] == true && it.isNotEmpty()) negated += kind }
                else -> emptySet()
            }
            val kept = if (allowed != null) values.filter { it in allowed }.toSet() else values
            if (kept.isEmpty()) negated -= kind
            return kept
        }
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
        val status = TaskStatusFilter.entries.firstOrNull { it.key == statusRaw } ?: if (completed) TaskStatusFilter.Done else TaskStatusFilter.Open
        val group = root["group"]
        return TaskView(
            // Status "All" of older versions: the open tasks with Completed on.
            status = if (status == TaskStatusFilter.Any) TaskStatusFilter.Open else status,
            showCompleted = root["showCompleted"] == true || status == TaskStatusFilter.Any,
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
            // Not stored: the list's own grouping. A grouping this app does not know: none.
            group = if (group == null) TaskView.of(baseOf(root)).group else TaskGrouping.entries.firstOrNull { it.key == group } ?: TaskGrouping.None,
            order = (root["order"] as? List<*>)?.filterIsInstance<String>()?.filter { it.length <= 200 }?.take(ManualOrder.MAX) ?: emptyList(),
        )
    }

    /** Same conditions, sort, group and Completed (value order doesn't matter; Status "All" is Open with Completed, as [decode] reads it). */
    fun same(a: TaskView, b: TaskView): Boolean = settled(a) == settled(b)

    private fun settled(v: TaskView) = if (v.status == TaskStatusFilter.Any) v.copy(status = TaskStatusFilter.Open, showCompleted = true) else v

    /** [list] with nothing changed: not worth saving, and not mistaken for a view. */
    fun isPlain(v: TaskView, list: TaskList): Boolean = same(v, TaskView.of(list))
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

    /** Any value [parse] returns (maps, lists, strings, numbers, booleans, null) as JSON text. */
    fun write(v: Any?): String = when (v) {
        null -> "null"
        is String -> str(v)
        is Boolean -> v.toString()
        is Double -> if (!v.isFinite()) "null" else if (v == Math.floor(v) && kotlin.math.abs(v) < 1e15) v.toLong().toString() else v.toString()
        is Number -> write(v.toDouble())
        is Map<*, *> -> v.entries.joinToString(",", "{", "}") { (k, x) -> str(k.toString()) + ":" + write(x) }
        is Collection<*> -> v.joinToString(",", "[", "]") { write(it) }
        else -> str(v.toString())
    }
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
