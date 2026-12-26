package com.notivelo.app.ui.workspace

import com.notivelo.app.ui.settings.AccountController
import com.notivelo.core.TaskTeam

/** One row of the Teams list: a team and how deep it sits (subteams are one level down). */
class TeamRow(val team: TaskTeam, val depth: Int)

object TeamRules {
    const val NAME_MAX = 60
    const val TAG_MAX = 40

    fun teamNameOk(name: String) = name.trim().length in 1..NAME_MAX

    /** A tag's name as the server keeps it: no leading #, at most 40 characters. */
    fun tagName(name: String) = name.trim().removePrefix("#").trim()

    fun tagNameOk(name: String) = tagName(name).length in 1..TAG_MAX

    /** The teams as the list shows them: each top-level team followed by its subteams, in the order given. A subteam whose parent is missing shows at the top. */
    fun rows(teams: List<TaskTeam>): List<TeamRow> {
        val ids = teams.map { it.id }.toSet()
        val top = teams.filter { it.parentId == null || it.parentId !in ids }
        return top.flatMap { t -> listOf(TeamRow(t, 0)) + teams.filter { it.parentId == t.id }.map { TeamRow(it, 1) } }
    }

    fun memberCount(team: TaskTeam, memberIds: Set<String>) = team.memberIds.count { it in memberIds }

    fun membersText(n: Int) = if (n == 0) "No members" else "$n member${if (n == 1) "" else "s"}"

    /** [ids] with [id] in or out. */
    fun toggle(ids: List<String>, id: String): List<String> = if (id in ids) ids - id else ids + id
}

/** Teams and tags: owners and admins make, rename, recolour and delete them; the lists in the app state are read again afterwards. */
internal class TeamsCalls(private val c: AccountController, private val onChanged: () -> Unit) {
    private fun ws(): String? = c.state.value.workspaceId

    private fun write(what: String, call: () -> Unit, notice: String? = null) {
        c.run(what, call) {
            if (notice != null) c.setNotice(notice)
            onChanged()
        }
    }

    fun load() = onChanged()

    fun createTeam(name: String, parentId: String?) {
        val w = ws() ?: return
        if (!TeamRules.teamNameOk(name)) return
        write("Could not create the team.", { c.backend.createTeam(w, name.trim(), null, parentId, emptyList()) }, "Team created")
    }

    fun renameTeam(id: String, name: String) {
        if (!TeamRules.teamNameOk(name)) return
        write("Could not rename the team.", { c.backend.renameTeam(id, name.trim()) })
    }

    fun recolorTeam(id: String, color: String) = write("Could not change the colour.", { c.backend.recolorTeam(id, color) })

    fun setTeamMembers(id: String, userIds: List<String>) = write("Could not change the members.", { c.backend.setTeamMembers(id, userIds) })

    fun deleteTeam(id: String) = write("Could not delete the team.", { c.backend.deleteTeam(id) }, "Team deleted")

    /** Settings > Tags > New tag: anyone who can edit adds one; it takes the next colour of the wheel, as a tag made from a task does. */
    fun createTag(name: String) {
        val w = ws() ?: return
        val tags = c.state.value.tags
        if (!com.notivelo.app.ui.tasks.NewTagRules.ok(name, tags)) return
        write("Could not add the tag.", { c.backend.createTag(w, com.notivelo.app.ui.tasks.NewTagRules.clean(name), com.notivelo.app.ui.tasks.TagColors.next(tags.size)) }, "Tag added")
    }

    /** Settings > Tags > New tag with a colour picked in the dialog (the web's tag editor): a name that is taken, empty or too long is not sent. */
    fun createTagColored(name: String, color: String) {
        val w = ws() ?: return
        if (com.notivelo.app.ui.tasks.TagEditorRules.problem(name, c.state.value.tags, null) != null) return
        write("Could not add the tag.", { c.backend.createTag(w, com.notivelo.app.ui.tasks.TagEditorRules.clean(name), color) }, "Tag added")
    }

    /** How many tasks carry each tag, asked fresh (the list's counts and the delete confirm); null when the server could not be asked. */
    fun tagUsage(done: (Map<String, Int>?) -> Unit) {
        val w = ws()
        if (w == null) {
            done(null)
            return
        }
        c.run("", { com.notivelo.app.ui.tasks.TagEditorRules.counts(c.backend.tagUsage(w)) }, onError = { done(null) }) { done(it) }
    }

    /** A rename to a name another tag has (any case) is not sent: the dialog says so (the web's rule); the tag's own name is fine. */
    fun renameTag(id: String, name: String) {
        if (!TeamRules.tagNameOk(name)) return
        if (com.notivelo.app.ui.tasks.TagEditorRules.problem(name, c.state.value.tags, id) != null) return
        write("Could not rename the tag.", { c.backend.renameTag(id, TeamRules.tagName(name)) })
    }

    fun recolorTag(id: String, color: String) = write("Could not change the colour.", { c.backend.recolorTag(id, color) })

    fun deleteTag(id: String) = write("Could not delete the tag.", { c.backend.deleteTag(id) }, "Tag deleted")
}
