package com.notivelo.app.data

import androidx.compose.runtime.Immutable
import org.json.JSONObject

/**
 * Someone else who has the page open (the web's `PagePresence`, Apple's `PagePerson`): one entry per person, even with several
 * devices.
 */
@Immutable
data class PagePerson(
    val id: String,
    val name: String,
    val color: String,
    /** False when everyone with this user id is read-only here (viewers). */
    val canEdit: Boolean,
    /** How many devices this person has the page open on. */
    val sessions: Int,
)

object Presence {
    /** Everyone else on the page from the core's presence states (JSON `{"user": {id, name, color, canEdit}, …}`), sorted by name. */
    fun people(states: List<String>, me: String?): List<PagePerson> {
        val byId = linkedMapOf<String, PagePerson>()
        for (s in states) {
            val user = try { JSONObject(s).optJSONObject("user") } catch (e: Exception) { null } ?: continue
            val id = user.optString("id", "")
            if (id.isEmpty() || id == me) continue
            val canEdit = user.optBoolean("canEdit", true)
            val known = byId[id]
            byId[id] = if (known != null) {
                known.copy(sessions = known.sessions + 1, canEdit = known.canEdit || canEdit)
            } else {
                PagePerson(id, user.optString("name", "").ifEmpty { "Someone" }, user.optString("color", "").ifEmpty { "#888888" }, canEdit, 1)
            }
        }
        return byId.values.sortedBy { it.name.lowercase() }
    }

    /** "Ann is here" / "3 people are here" (the avatar stack's label). */
    fun label(people: List<PagePerson>) = if (people.size == 1) "${people[0].name} is here" else "${people.size} people are here"

    /** The stack's avatars: up to [max]; with more people the last slot is "+N" (so [max] slots in all, as the web). */
    fun shown(people: List<PagePerson>, max: Int): Pair<List<PagePerson>, Int> {
        val shown = people.take(if (people.size > max) max - 1 else max)
        return shown to people.size - shown.size
    }

    /** "editing" or "viewing", with the device count when more than one. */
    fun role(p: PagePerson) = (if (p.canEdit) "editing" else "viewing") + if (p.sessions > 1) " · ${p.sessions} devices" else ""

    /** How long to wait before reading presence again: quickly while someone else is here (their carets move). */
    fun pollMillis(people: Int, unsent: Int) = if (people > 0 || unsent > 0) 500L else 2000L
}
