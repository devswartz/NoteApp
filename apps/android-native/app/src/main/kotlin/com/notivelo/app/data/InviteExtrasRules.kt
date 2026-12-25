package com.notivelo.app.data

/** A notebook to give on joining, with the access: "view", "edit" or "manage". */
data class InviteGive(val id: String, val role: String)

/** The Teams and notebooks of an invite (the web's MembersPanel.tsx): when the pickers show, their words, and what a pick does. */
object InviteExtrasRules {
    const val TEAMS_TITLE = "Add to Teams"
    const val NOTEBOOKS_TITLE = "Give notebooks"
    const val NOTEBOOKS_HEADING = "Notebooks you manage"

    /** The access a picked notebook starts with. */
    const val DEFAULT_ROLE = "edit"
    val roles = listOf("view", "edit", "manage")

    /** The row of pickers shows when there is a Team to join or a notebook to give. */
    fun offered(teams: Int, notebooks: Int) = teams > 0 || notebooks > 0

    fun teamsLabel(picked: Int) = if (picked > 0) "Teams ($picked)" else TEAMS_TITLE
    fun notebooksLabel(picked: Int) = if (picked > 0) "Notebooks ($picked)" else NOTEBOOKS_TITLE

    fun roleLabel(role: String) = when (role) {
        "view" -> "View"
        "manage" -> "Manage"
        else -> "Edit"
    }

    /** Picking a Team again takes it off; a new pick goes last. */
    fun toggleTeam(picked: List<String>, id: String): List<String> = if (id in picked) picked - id else picked + id

    /** Picking a notebook again takes it off; a new pick goes last, with Edit. */
    fun toggleNotebook(picked: List<InviteGive>, id: String): List<InviteGive> =
        if (picked.any { it.id == id }) picked.filter { it.id != id } else picked + InviteGive(id, DEFAULT_ROLE)

    fun setRole(picked: List<InviteGive>, id: String, role: String): List<InviteGive> = picked.map { if (it.id == id) it.copy(role = role) else it }

    /** The chip's words: the name, or "Team" / "Notebook" when it is no longer in the list. */
    fun teamChip(name: String?) = name ?: "Team"
    fun notebookChip(name: String?) = name ?: "Notebook"

    fun removeTeamLabel(name: String?) = "Don’t add to ${name ?: "team"}"
    fun removeNotebookLabel(name: String?) = "Don’t give ${name ?: "notebook"}"
    fun accessLabel(name: String?) = "Access to ${name ?: "notebook"}"
}
