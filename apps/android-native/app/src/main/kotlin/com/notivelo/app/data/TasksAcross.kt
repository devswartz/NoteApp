package com.notivelo.app.data

import com.notivelo.core.SavedViewCalendarMode
import com.notivelo.core.SavedViewInfo
import com.notivelo.core.SavedViewPresentation
import com.notivelo.core.Task
import com.notivelo.core.TaskBulkOutcome
import com.notivelo.core.TaskBulkSkipReason
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam
import com.notivelo.core.Workspace
import com.notivelo.core.WorkspaceMember

/*
 * Tasks across workspaces (docs/rewrite/tasks-workspaces-calendar.md §4, the web's src/pages/tasks/scope.ts, scopeFacets.ts and
 * presentation.ts; the Windows app's TasksAcrossRules): the pure rules every Tasks control follows once the list spans several
 * workspaces. "Selected" = the workspaces in the Tasks filter (empty = every membership). No Android imports: the JVM tests load it.
 */

/** A section of the saved views list: "My views" ([workspaceId] null), then "Shared in <Workspace>". */
data class SavedViewSection(val workspaceId: String?, val workspaceName: String, val views: List<SavedViewInfo>)

/** Where quick add may put a task: the workspaces offered (never a viewer's) and the one it starts on. */
data class QuickAddTargets(val workspaces: List<Workspace>, val defaultId: String?) {
    /** The "Add to" picker shows only when there is a choice. */
    val asks: Boolean get() = workspaces.size > 1
}

/** One tag or team name across the selected workspaces: every id with that name (the first workspace's spelling and colour). */
data class MergedName(val key: String, val name: String, val color: String, val ids: List<String>)

/** A person bulk Assign offers; [notIn] names a workspace of the picked tasks they are not a member of (shown disabled). */
data class AssignChoice(val id: String, val name: String, val color: String, val notIn: String?)

/** What a bulk change across workspaces left alone, by reason. */
data class BulkSkips(val viewOnly: Int = 0, val noTeam: Int = 0, val noTag: Int = 0, val other: Int = 0) {
    val total: Int get() = viewOnly + noTeam + noTag + other
}

object TasksAcross {
    /** The workspaces the task list shows: the filter's (those still there), else all of them, in the user's order. */
    fun selected(filter: Set<String>, all: List<Workspace>): List<String> {
        val picked = filter.filter { id -> all.any { it.id == id } }.toSet()
        return if (picked.isEmpty()) all.map { it.id } else all.filter { it.id in picked }.map { it.id }
    }

    /** The chip/menu's words: "All workspaces", the one workspace's name, or "{n} workspaces". */
    fun filterLabel(filter: Set<String>, all: List<Workspace>, allWords: String, some: (Int) -> String): String {
        val picked = filter.filter { id -> all.any { it.id == id } }
        if (picked.isEmpty() || picked.size == all.size) return allWords
        if (picked.size == 1) return all.first { it.id == picked[0] }.name
        return some(picked.size)
    }

    /** Names match case-insensitively, ignoring surrounding spaces. */
    fun nameKey(name: String): String = name.trim().lowercase()

    /** Tags (or teams) merged by name, in the order met (callers give them in workspace order): one entry per name with every id. */
    fun mergeByName(items: List<Triple<String, String, String>>): List<MergedName> {
        val order = mutableListOf<String>()
        val map = HashMap<String, Triple<String, String, MutableList<String>>>()
        for ((id, name, color) in items) {
            val key = nameKey(name)
            val m = map.getOrPut(key) { order += key; Triple(name.trim(), color, mutableListOf()) }
            if (id !in m.third) m.third += id
        }
        return order.map { k -> map.getValue(k).let { MergedName(k, it.first, it.second, it.third) } }
    }

    fun mergedTags(tags: List<TaskTag>): List<MergedName> = mergeByName(tags.map { Triple(it.id, it.name, it.color) })

    /** Teams merge by their full name ("Sales › North"): same-named subteams of two teams stay two. */
    fun mergedTeams(teams: List<TaskTeam>): List<MergedName> = mergeByName(teams.map { Triple(it.id, TaskEdit.teamLabel(it, teams), it.color) })

    /**
     * Stored ids → every id with the same names among [items] (the selected workspaces' tags or teams). An id that isn't among them (a
     * workspace not selected now) stays, so it still matches when that workspace is back.
     */
    fun expandByName(ids: Collection<String>, items: List<Pair<String, String>>): Set<String> {
        val out = LinkedHashSet(ids)
        val names = ids.mapNotNull { id -> items.firstOrNull { it.first == id }?.second?.let(::nameKey) }.toSet()
        if (names.isEmpty()) return out
        for ((id, name) in items) if (nameKey(name) in names) out += id
        return out
    }

    /** Lists of the selected workspaces: tags, teams and people (people once each, by user id). */
    fun <T> inSelected(by: Map<String, List<T>>, selected: List<String>): List<T> = selected.flatMap { by[it].orEmpty() }

    fun people(by: Map<String, List<WorkspaceMember>>, selected: List<String>): List<WorkspaceMember> = inSelected(by, selected).distinctBy { it.id }

    // ---- saved views above workspaces ----

    /** Personal views are always listed; a shared view only while its workspace is in the filter (All counts). */
    fun listed(v: SavedViewInfo, filter: Set<String>): Boolean {
        val ws = v.sharedWorkspaceId ?: return true
        return filter.isEmpty() || ws in filter
    }

    /** "My views" (always there, even empty), then one "Shared in X" per workspace (in workspace order) that has listed shared views. */
    fun sections(views: List<SavedViewInfo>, filter: Set<String>, workspaces: List<Workspace>): List<SavedViewSection> {
        val listed = views.filter { listed(it, filter) }.sortedBy { it.position }
        val out = mutableListOf(SavedViewSection(null, "", listed.filter { it.sharedWorkspaceId == null }))
        val rank = workspaces.withIndex().associate { it.value.id to it.index }
        listed.filter { it.sharedWorkspaceId != null }.groupBy { it.sharedWorkspaceId!! }.entries
            .sortedBy { rank[it.key] ?: Int.MAX_VALUE }
            .forEach { (ws, list) -> out += SavedViewSection(ws, workspaces.firstOrNull { it.id == ws }?.name.orEmpty(), list) }
        return out
    }

    /**
     * The workspace filter a view opens with: a shared view's workspace, a personal view's picks (those that still exist), or all
     * (empty). Null: a picked view whose workspaces are all gone (the user picks again).
     */
    fun filterOf(v: SavedViewInfo, all: List<Workspace>): Set<String>? {
        v.sharedWorkspaceId?.let { ws -> return if (all.any { it.id == ws }) setOf(ws) else null }
        if (v.scopeGone) return null
        if (v.allWorkspaces || v.workspaceIds.isEmpty()) return emptySet()
        val live = all.filter { it.id in v.workspaceIds }.map { it.id }
        if (live.isEmpty()) return null
        return if (live.size == all.size) emptySet() else live.toSet()
    }

    /** The scope a personal view is saved with: the filter as picked (empty = all; every workspace picked = all). */
    fun scopeOf(filter: Set<String>, all: List<Workspace>): List<String> {
        val picked = all.filter { it.id in filter }.map { it.id }
        return if (picked.size == all.size) emptyList() else picked
    }

    /** The workspace filter on screen differs from the one the view opens with (a shared view's is fixed: never). */
    fun scopeDiffers(v: SavedViewInfo, filter: Set<String>, all: List<Workspace>): Boolean {
        if (v.sharedWorkspaceId != null) return false
        val want = filterOf(v, all) ?: return false
        return want != scopeOf(filter, all).toSet()
    }

    /** What is on screen differs from what the view opens as (a list view's calendar mode doesn't matter): the web's presentationDiffers. */
    fun presentationDiffers(v: SavedViewInfo, calendar: Boolean, mode: CalendarMode): Boolean {
        val want = v.presentation == SavedViewPresentation.CALENDAR
        if (want != calendar) return true
        return calendar && (v.calendarMode ?: SavedViewCalendarMode.MONTH) != mode.toSaved()
    }

    fun CalendarMode.toSaved(): SavedViewCalendarMode = if (this == CalendarMode.Week) SavedViewCalendarMode.WEEK else SavedViewCalendarMode.MONTH
    fun SavedViewCalendarMode?.toMode(): CalendarMode = if (this == SavedViewCalendarMode.WEEK) CalendarMode.Week else CalendarMode.Month

    /** Sharing a view needs owner or admin in that workspace. */
    fun canShareIn(ws: Workspace?): Boolean = ws?.role == "owner" || ws?.role == "admin"

    // ---- quick add ----

    /**
     * Quick add's targets (the core's quick_add_targets): the selected workspaces the user may add to (never a viewer's), or every
     * such workspace when none of the selected ones takes tasks. Starts on the only one, else the last used, else the default, else the first.
     */
    fun quickAddTargets(all: List<Workspace>, filter: Set<String>, lastUsed: String?, defaultWs: String?): QuickAddTargets {
        val editable = all.filter { it.role != "viewer" }
        val picked = editable.filter { it.id in filter }
        val offered = picked.ifEmpty { editable }
        fun has(id: String?) = id != null && offered.any { it.id == id }
        val start = when {
            offered.size == 1 -> offered[0].id
            has(lastUsed) -> lastUsed
            has(defaultWs) -> defaultWs
            else -> offered.firstOrNull()?.id
        }
        return QuickAddTargets(offered, start)
    }

    /** A team picked in one workspace as the team of the same full name in [target] (none when it has none). */
    fun teamIn(teamId: String?, teamsBy: Map<String, List<TaskTeam>>, target: String): String? {
        val id = teamId ?: return null
        val list = teamsBy[target].orEmpty()
        if (list.any { it.id == id }) return id
        val from = teamsBy.values.firstOrNull { teams -> teams.any { it.id == id } } ?: return null
        val name = nameKey(TaskEdit.teamLabel(from.first { it.id == id }, from))
        return list.firstOrNull { nameKey(TaskEdit.teamLabel(it, list)) == name }?.id
    }

    /** Tags picked in one workspace as the tags of the same names in [target] (existing ones only). */
    fun tagsIn(tagIds: List<String>, tagsBy: Map<String, List<TaskTag>>, target: String): List<String> {
        val list = tagsBy[target].orEmpty()
        val all = tagsBy.values.flatten()
        return tagIds.mapNotNull { id ->
            if (list.any { it.id == id }) id
            else all.firstOrNull { it.id == id }?.name?.let { n -> list.firstOrNull { nameKey(it.name) == nameKey(n) }?.id }
        }.distinct()
    }

    /** The assignee carries over only when they are a member of [target]. */
    fun assigneeIn(assigneeId: String?, membersBy: Map<String, List<WorkspaceMember>>, target: String): String? =
        assigneeId?.takeIf { id -> membersBy[target].orEmpty().any { it.id == id } }

    // ---- bulk ----

    /** The picked tasks a bulk change may touch, and how many it leaves alone as view only. */
    fun partition(ids: List<String>, editable: (String) -> Boolean): Pair<List<String>, Int> {
        val ok = ids.filter(editable)
        return ok to (ids.size - ok.size)
    }

    /** What the core's bulk call skipped, by reason. */
    fun skips(outcome: TaskBulkOutcome): BulkSkips = skips(outcome.skipped.map { it.reason })

    fun skips(reasons: List<TaskBulkSkipReason>): BulkSkips = BulkSkips(
        viewOnly = reasons.count { it == TaskBulkSkipReason.VIEW_ONLY },
        noTeam = reasons.count { it == TaskBulkSkipReason.NO_SUCH_TEAM },
        noTag = reasons.count { it == TaskBulkSkipReason.NO_SUCH_TAG },
        other = reasons.count { it == TaskBulkSkipReason.NOT_FOUND || it == TaskBulkSkipReason.INVALID },
    )

    /**
     * Bulk Assign's people: the members of the picked tasks' workspaces, once each; someone missing from one of those workspaces
     * is offered disabled with that workspace's name ("Not in X"). Viewers are not offered.
     */
    fun assignChoices(tasks: List<Task>, membersBy: Map<String, List<WorkspaceMember>>, workspaces: List<Workspace>): List<AssignChoice> {
        val wss = workspaces.map { it.id }.filter { w -> tasks.any { it.workspaceId == w } }
        val people = wss.flatMap { membersBy[it].orEmpty() }.filter { it.role != "viewer" }.distinctBy { it.id }.sortedBy { it.name.lowercase() }
        return people.map { m ->
            val missing = wss.firstOrNull { w -> membersBy[w].orEmpty().none { it.id == m.id && it.role != "viewer" } }
            AssignChoice(m.id, m.name, m.color, missing?.let { w -> workspaces.firstOrNull { it.id == w }?.name.orEmpty() })
        }
    }
}

/** A per-workspace view (older servers, the look scenes) as a view above workspaces: its workspace is its scope; always a list. */
object LegacyViews {
    fun saved(v: com.notivelo.core.TaskViewInfo): SavedViewInfo = SavedViewInfo(
        id = v.id,
        ownerId = v.ownerId,
        sharedWorkspaceId = if (v.shared) v.workspaceId else null,
        allWorkspaces = false,
        workspaceIds = listOf(v.workspaceId),
        scopeGone = false,
        presentation = SavedViewPresentation.LIST,
        calendarMode = null,
        name = v.name,
        queryJson = v.queryJson,
        position = v.position,
        createdAt = v.createdAt,
        updatedAt = v.createdAt,
        canEdit = true,
    )
}

/**
 * The bulk toasts across workspaces, in en.json's words (`tasks.bulk.skippedViewOnly` "{count} not changed: view only",
 * `tasks.bulk.teamMissing`, `android.tasks.skipped`): "Rescheduled · 3 tasks · 2 not changed: view only".
 */
object BulkText {
    fun skipped(s: BulkSkips, teamName: String?): String = listOfNotNull(
        s.viewOnly.takeIf { it > 0 }?.let { "$it not changed: view only" },
        s.noTeam.takeIf { it > 0 }?.let { "$it skipped: no team named ${teamName ?: "that"} in their workspace" },
        s.noTag.takeIf { it > 0 }?.let { "$it skipped: no tag of that name in their workspace" },
        s.other.takeIf { it > 0 }?.let { "$it not changed" },
    ).joinToString(" · ")

    fun done(label: String, changed: Int, s: BulkSkips, teamName: String?): String {
        val head = "$label · $changed task${if (changed == 1) "" else "s"}"
        val tail = skipped(s, teamName)
        return if (tail.isEmpty()) head else "$head · $tail"
    }
}
