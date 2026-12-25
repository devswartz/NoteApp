package com.notivelo.app.ui.tasks

import com.notivelo.core.TaskTag

// The task tag picker's rules (docs/design/task-tag-picker.md): the core's `tag_picker.rs`, and the same rules here where the
// core's library is not loaded (JVM tests, the look scenes).

/** What Enter in the picker's search box does. */
sealed class TagEnterDo {
    object Nothing : TagEnterDo()

    /** The typed text is exactly this tag's name: tick or untick it. */
    data class Toggle(val tagId: String) : TagEnterDo()

    /** Create a tag with this name in the task's workspace and give it to the task. */
    data class Create(val name: String) : TagEnterDo()
}

object TagPickRules {
    const val NAME_MAX = 40

    private inline fun <T> core(call: () -> T, plain: () -> T): T = runCatching(call).getOrElse { plain() }

    /** What was typed, cleaned: a leading # dropped, trimmed, cut to 40 characters. */
    fun query(typed: String): String = core({ com.notivelo.core.tagPickerQuery(typed) }) { plainQuery(typed) }

    /** The tags that match the typed text (case-insensitive substring; nothing typed: all), in order. */
    fun filter(typed: String, tags: List<TaskTag>): List<TaskTag> = core({ com.notivelo.core.tagPickerFilter(typed, tags) }) { plainFilter(typed, tags) }

    /** The name to offer as Create tag “name”: the cleaned text when it is not the full name of a tag (any case); else null. */
    fun createName(typed: String, tags: List<TaskTag>): String? = core({ com.notivelo.core.tagPickerCreateName(typed, tags) }) { plainCreateName(typed, tags) }

    fun enter(typed: String, tags: List<TaskTag>): TagEnterDo = core({
        when (val e = com.notivelo.core.tagPickerEnter(typed, tags)) {
            is com.notivelo.core.TagEnter.Toggle -> TagEnterDo.Toggle(e.tagId)
            is com.notivelo.core.TagEnter.Create -> TagEnterDo.Create(e.name)
            else -> TagEnterDo.Nothing
        }
    }) { plainEnter(typed, tags) }

    fun plainQuery(typed: String): String = typed.trimStart().trimStart('#').trim().take(NAME_MAX).trim()

    fun plainFilter(typed: String, tags: List<TaskTag>): List<TaskTag> {
        val q = plainQuery(typed).lowercase()
        return tags.filter { q.isEmpty() || it.name.lowercase().contains(q) }
    }

    fun plainCreateName(typed: String, tags: List<TaskTag>): String? {
        val q = plainQuery(typed)
        return if (q.isEmpty() || tags.any { it.name.lowercase() == q.lowercase() }) null else q
    }

    fun plainEnter(typed: String, tags: List<TaskTag>): TagEnterDo {
        val q = plainQuery(typed)
        if (q.isEmpty()) return TagEnterDo.Nothing
        val hit = tags.firstOrNull { it.name.lowercase() == q.lowercase() }
        return if (hit != null) TagEnterDo.Toggle(hit.id) else TagEnterDo.Create(q)
    }
}

/** A new tag's name in Settings > Tags (the web's TagsSettings): what is wrong with it, in the web's words; null when it can be added. */
object NewTagRules {
    /** The name as kept: no leading #, trimmed. */
    fun clean(name: String): String = name.trim().trimStart('#').trim()

    /** Empty is not an error to show (the button is just off): see [ok]. */
    fun error(name: String, tags: List<TaskTag>): String? {
        val n = clean(name)
        if (n.length > TagPickRules.NAME_MAX) return "Tag names are up to 40 characters."
        val same = tags.firstOrNull { it.name.equals(n, ignoreCase = true) }
        if (n.isNotEmpty() && same != null) return "A tag named “${same.name}” already exists."
        return null
    }

    fun ok(name: String, tags: List<TaskTag>): Boolean = clean(name).isNotEmpty() && error(name, tags) == null

    /** Who may add a tag: anyone who can edit in the workspace (not a viewer). */
    fun canAdd(role: String?): Boolean = role != null && role != "viewer"
}

/** Why a typed name can't be a tag's name in Settings > Tags (the web's `tagNameProblem`). */
enum class TagNameFault { Empty, TooLong, Duplicate }

/**
 * The tag editor in Settings > Tags (docs/design/tag-editor.md): the core's `tag_editor.rs`, and the same rules here where the
 * core's library is not loaded (JVM tests, the look scenes).
 */
object TagEditorRules {
    /** The nine colours a tag can take, in the web editor's order; a new tag starts on the next one of the cycle. */
    val colours = listOf("#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6", "#64748b")

    fun nextColour(existing: Int): String = colours[existing.mod(colours.size)]

    /** The name as the server keeps it: leading # dropped, trimmed. */
    fun clean(raw: String): String = raw.trim().trimStart('#').trim()

    /** Why [raw] can't be a tag's name, or null. [exceptId]: the tag being renamed (its own name is fine). Any case, like the server. */
    fun problem(raw: String, tags: List<TaskTag>, exceptId: String?): TagNameFault? = runCatching {
        when (com.notivelo.core.tagEditorNameProblem(raw, tags, exceptId)) {
            com.notivelo.core.TagNameProblem.EMPTY -> TagNameFault.Empty
            com.notivelo.core.TagNameProblem.TOO_LONG -> TagNameFault.TooLong
            com.notivelo.core.TagNameProblem.DUPLICATE -> TagNameFault.Duplicate
            null -> null
        }
    }.getOrElse { plainProblem(raw, tags, exceptId) }

    fun plainProblem(raw: String, tags: List<TaskTag>, exceptId: String?): TagNameFault? {
        val name = clean(raw)
        if (name.isEmpty()) return TagNameFault.Empty
        if (name.length > TagPickRules.NAME_MAX) return TagNameFault.TooLong
        return if (tags.any { it.id != exceptId && it.name.equals(name, ignoreCase = true) }) TagNameFault.Duplicate else null
    }

    /** The fault to say under the field: an empty name is not one (the button is just off). */
    fun shown(fault: TagNameFault?): TagNameFault? = fault.takeIf { it == TagNameFault.TooLong || it == TagNameFault.Duplicate }

    /** Tag id to how many tasks carry it, from the server's list; a tag the server gave no count for is left out. */
    fun counts(usage: List<com.notivelo.core.TagUsage>): Map<String, Int> =
        usage.mapNotNull { u -> u.taskCount?.let { u.tagId to it.toInt() } }.toMap()
}
