package com.notivelo.app.ui.workspace

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AVATAR_COLORS
import com.notivelo.app.data.AppState
import com.notivelo.app.data.MemberRules
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.ColorSwatches
import com.notivelo.app.ui.settings.ConfirmDialog
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsCard
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.SettingsField
import com.notivelo.app.ui.settings.SwitchToggle
import com.notivelo.app.ui.settings.bodyScale
import com.notivelo.app.ui.tappable
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam

/** Something a row's "…" menu offers. */
private class MenuAction(val label: String, val danger: Boolean = false, val run: () -> Unit)

@Composable
private fun RowMenu(actions: List<MenuAction>) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    Box {
        Box(Modifier.size(36.dp).tappable { open = true }, contentAlignment = Alignment.Center) { LIcon(Ic.ellipsis, 18.dp, p.text2) }
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            containerColor = p.bgElevated,
            shape = RoundedCornerShape(12.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, p.border),
        ) {
            for (a in actions) {
                DropdownMenuItem(
                    text = { WText(a.label, 14f, if (a.danger) p.danger else p.text) },
                    onClick = {
                        open = false
                        a.run()
                    },
                )
            }
        }
    }
}

@Composable
private fun NameDialog(title: String, label: String, initial: String, confirm: String, ok: (String) -> Boolean, onConfirm: (String) -> Unit, onClose: () -> Unit) {
    var text by remember { mutableStateOf(initial) }
    SettingsDialog(
        title = title,
        description = null,
        onClose = onClose,
        footer = {
            SettingsButton("Cancel", onClose)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton(confirm, { onConfirm(text) }, kind = ButtonKind.Primary, enabled = ok(text))
        },
    ) {
        SettingsField(label, text, { text = it }, ime = ImeAction.Done, onDone = { if (ok(text)) onConfirm(text) })
    }
}

@Composable
private fun ColorDialog(selected: String, onPick: (String) -> Unit, onClose: () -> Unit) {
    SettingsDialog(
        title = "Colour",
        description = null,
        onClose = onClose,
        footer = { SettingsButton("Cancel", onClose) },
    ) {
        ColorSwatches(AVATAR_COLORS, selected) { onPick(it) }
    }
}

@Composable
private fun MembersDialog(team: TaskTeam, state: AppState, onSave: (List<String>) -> Unit, onClose: () -> Unit) {
    val p = pal()
    var chosen by remember { mutableStateOf(team.memberIds) }
    SettingsDialog(
        title = "Members of ${team.name}",
        description = null,
        onClose = onClose,
        footer = {
            SettingsButton("Cancel", onClose)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton("Save", { onSave(chosen) }, kind = ButtonKind.Primary)
        },
    ) {
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 320.dp)) {
            items(state.members, key = { it.id }) { m ->
                Row(
                    Modifier.fillMaxWidth().height(44.dp).tappable { chosen = TeamRules.toggle(chosen, m.id) },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    WText(m.name, 14f, p.text, Modifier.weight(1f))
                    SwitchToggle(m.id in chosen, { chosen = TeamRules.toggle(chosen, m.id) })
                }
            }
        }
    }
}

/** Workspace settings > Teams (`TeamsPanel`): teams with subteams one level deep; owners and admins add, rename, recolour, set members and delete. */
@Composable
fun TeamsSection(state: AppState, actions: ShellActions) {
    val p = pal()
    val k = bodyScale()
    LaunchedEffect(state.workspaceId) { actions.account.loadTeamsAndTags() }
    val admin = MemberRules.canManage(state.workspace?.role)
    var creating by remember { mutableStateOf<String?>(null) }
    var newTeam by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf<TaskTeam?>(null) }
    var recoloring by remember { mutableStateOf<TaskTeam?>(null) }
    var members by remember { mutableStateOf<TaskTeam?>(null) }
    var deleting by remember { mutableStateOf<TaskTeam?>(null) }
    val memberIds = remember(state.members) { state.members.map { it.id }.toSet() }
    if (admin) {
        Row(Modifier.fillMaxWidth().padding(bottom = 16.dp), horizontalArrangement = Arrangement.End) {
            SettingsButton("New team", { newTeam = true }, icon = Ic.plus)
        }
    }
    if (state.teams.isEmpty()) {
        SettingsCard(title = "No teams yet", description = if (admin) "Create teams like “Elders” or “Staff”, with subteams one level deep." else "Owners and admins can create teams.") {}
    } else {
        SettingsCard {
            for ((i, row) in TeamRules.rows(state.teams).withIndex()) {
                val t = row.team
                if (i > 0) Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border))
                Row(
                    Modifier.fillMaxWidth().padding(start = (row.depth * 24).dp).height(48.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(Modifier.size(12.dp).background(parseHex(t.color), CircleShape))
                    Column(Modifier.weight(1f)) {
                        WText(t.name, 14f * k, p.text, weight = 500, lineHeight = 1.3f)
                        WText(TeamRules.membersText(TeamRules.memberCount(t, memberIds)), 12.5f * k, p.textMuted, lineHeight = 1.3f)
                    }
                    if (admin) {
                        RowMenu(
                            buildList {
                                add(MenuAction("Members…") { members = t })
                                add(MenuAction("Rename…") { renaming = t })
                                if (t.parentId == null) add(MenuAction("Add subteam…") { creating = t.id })
                                add(MenuAction("Colour…") { recoloring = t })
                                add(MenuAction("Delete team", danger = true) { deleting = t })
                            },
                        )
                    }
                }
            }
        }
    }
    if (newTeam) {
        NameDialog("New team", "Name", "", "Create", TeamRules::teamNameOk, { newTeam = false; actions.account.createTeam(it, null) }, { newTeam = false })
    }
    creating?.let { parent ->
        val parentName = state.teams.firstOrNull { it.id == parent }?.name ?: "team"
        NameDialog("New subteam of $parentName", "Name", "", "Create", TeamRules::teamNameOk, { creating = null; actions.account.createTeam(it, parent) }, { creating = null })
    }
    renaming?.let { t ->
        NameDialog("Rename team", "Name", t.name, "Rename", TeamRules::teamNameOk, { renaming = null; actions.account.renameTeam(t.id, it) }, { renaming = null })
    }
    recoloring?.let { t -> ColorDialog(t.color, { recoloring = null; actions.account.recolorTeam(t.id, it) }, { recoloring = null }) }
    members?.let { t -> MembersDialog(t, state, { members = null; actions.account.setTeamMembers(t.id, it) }, { members = null }) }
    deleting?.let { t ->
        ConfirmDialog(
            title = "Delete “${t.name}”?",
            message = "Its subteams go too. Tasks lose the team; the tasks stay.",
            confirmLabel = "Delete team",
            danger = true,
            onConfirm = { deleting = null; actions.account.deleteTeam(t.id) },
            onClose = { deleting = null },
        )
    }
}

/** Settings > Tags > New tag: a name; a name that is taken or too long says so under the field (the web's words). */
@Composable
private fun NewTagDialog(tags: List<TaskTag>, onAdd: (String) -> Unit, onClose: () -> Unit) {
    val rules = com.notivelo.app.ui.tasks.NewTagRules
    var text by remember { mutableStateOf("") }
    SettingsDialog(
        title = "New tag",
        description = null,
        onClose = onClose,
        footer = {
            SettingsButton("Cancel", onClose)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton("Add tag", { onAdd(text) }, kind = ButtonKind.Primary, enabled = rules.ok(text, tags))
        },
    ) {
        SettingsField("Tag name", text, { text = it }, error = rules.error(text, tags), ime = ImeAction.Done, onDone = { if (rules.ok(text, tags)) onAdd(text) })
    }
}

/** Workspace settings > Tags (`TagsPanel`): the labels of the workspace's tasks; owners and admins rename, recolour and delete them. */
@Composable
fun TagsSection(state: AppState, actions: ShellActions) {
    val p = pal()
    val k = bodyScale()
    LaunchedEffect(state.workspaceId) { actions.account.loadTeamsAndTags() }
    val admin = MemberRules.canManage(state.workspace?.role)
    var renaming by remember { mutableStateOf<TaskTag?>(null) }
    var recoloring by remember { mutableStateOf<TaskTag?>(null) }
    var deleting by remember { mutableStateOf<TaskTag?>(null) }
    // Anyone who can edit adds a tag here (the web's "New tag"); renaming, recolouring and deleting stay with owners and admins.
    val canAdd = com.notivelo.app.ui.tasks.NewTagRules.canAdd(state.workspace?.role)
    var adding by remember { mutableStateOf(false) }
    if (canAdd) {
        Row(Modifier.fillMaxWidth().padding(bottom = 16.dp), horizontalArrangement = Arrangement.End) {
            SettingsButton("New tag", { adding = true }, modifier = Modifier.testTag("new-tag"), icon = Ic.plus)
        }
    }
    if (state.tags.isEmpty()) {
        SettingsCard(title = "No tags yet", description = if (canAdd) "Add one with New tag, e.g. “Waiting”." else "Anyone who can edit can add one.") {}
    } else {
        SettingsCard {
            for ((i, t) in state.tags.withIndex()) {
                if (i > 0) Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border))
                Row(Modifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.size(12.dp).background(parseHex(t.color), CircleShape))
                    WText("#" + t.name, 14f * k, p.text, Modifier.weight(1f), weight = 500, lineHeight = 1.3f)
                    if (admin) {
                        RowMenu(
                            listOf(
                                MenuAction("Rename…") { renaming = t },
                                MenuAction("Colour…") { recoloring = t },
                                MenuAction("Delete tag", danger = true) { deleting = t },
                            ),
                        )
                    }
                }
            }
        }
    }
    if (adding) NewTagDialog(state.tags, { adding = false; actions.account.createTag(it) }, { adding = false })
    renaming?.let { t -> NameDialog("Rename tag", "Name", t.name, "Rename", TeamRules::tagNameOk, { renaming = null; actions.account.renameTag(t.id, it) }, { renaming = null }) }
    recoloring?.let { t -> ColorDialog(t.color, { recoloring = null; actions.account.recolorTag(t.id, it) }, { recoloring = null }) }
    deleting?.let { t ->
        ConfirmDialog(
            title = "Delete “${t.name}”?",
            message = "It’s removed from every task. The tasks stay.",
            confirmLabel = "Delete tag",
            danger = true,
            onConfirm = { deleting = null; actions.account.deleteTag(t.id) },
            onClose = { deleting = null },
        )
    }
}
