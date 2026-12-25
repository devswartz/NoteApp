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
