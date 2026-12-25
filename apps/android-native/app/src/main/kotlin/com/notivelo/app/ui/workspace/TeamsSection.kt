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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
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
import com.notivelo.app.ui.tasks.NewTagRules
import com.notivelo.app.ui.tasks.TagEditorRules
import com.notivelo.app.ui.tasks.TagNameFault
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
private fun ColorDialog(colors: List<String>, selected: String, onPick: (String) -> Unit, onClose: () -> Unit) {
    SettingsDialog(
        title = "Colour",
        description = null,
        onClose = onClose,
        footer = { SettingsButton("Cancel", onClose) },
    ) {
        ColorSwatches(colors, selected) { onPick(it) }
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
    recoloring?.let { t -> ColorDialog(AVATAR_COLORS, t.color, { recoloring = null; actions.account.recolorTeam(t.id, it) }, { recoloring = null }) }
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

/** What is wrong with the typed tag name, in the web's words; null when nothing is to be said (an empty name just keeps the button off). */
@Composable
private fun tagFaultText(fault: TagNameFault?, typed: String): String? = when (TagEditorRules.shown(fault)) {
    TagNameFault.Duplicate -> stringResource(R.string.tagEditor_duplicate, TagEditorRules.clean(typed))
    TagNameFault.TooLong -> stringResource(R.string.tagEditor_tooLong)
    else -> null
}

/** "No tasks", "1 task", "N tasks". */
@Composable
private fun tagUsedText(n: Int): String = when (n) {
    0 -> stringResource(R.string.tagEditor_usedNone)
    1 -> stringResource(R.string.tagEditor_usedOne)
    else -> stringResource(R.string.tagEditor_usedMany, n.toString())
}

/**
 * Settings > Tags > New tag (the web's tag editor): a name and one of the nine colours, starting on the next of the cycle;
 * a name that is taken or too long says so under the field.
 */
@Composable
private fun NewTagDialog(tags: List<TaskTag>, onAdd: (String, String) -> Unit, onClose: () -> Unit) {
    val p = pal()
    var text by remember { mutableStateOf("") }
    var color by remember { mutableStateOf(TagEditorRules.nextColour(tags.size)) }
    val fault = TagEditorRules.problem(text, tags, null)
    SettingsDialog(
        title = stringResource(R.string.tagEditor_new),
        description = null,
        onClose = onClose,
        footer = {
            SettingsButton(stringResource(R.string.tagEditor_cancel), onClose)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton(stringResource(R.string.tagEditor_add), { onAdd(text, color) }, kind = ButtonKind.Primary, enabled = fault == null)
        },
    ) {
        SettingsField(
            stringResource(R.string.tagEditor_name), text, { text = it },
            error = tagFaultText(fault, text), ime = ImeAction.Done, onDone = { if (fault == null) onAdd(text, color) },
        )
        WText(stringResource(R.string.tagEditor_colour), 13f * bodyScale(), p.text, Modifier.padding(top = 12.dp, bottom = 6.dp), weight = 500, lineHeight = 1.3f)
        Box(Modifier.testTag("new-tag-colours")) { ColorSwatches(TagEditorRules.colours, color) { color = it } }
    }
}

/** Settings > Tags > Rename: the name another tag has (any case) or one too long says so and can't be saved; its own name is fine. */
@Composable
private fun RenameTagDialog(tag: TaskTag, tags: List<TaskTag>, onRename: (String) -> Unit, onClose: () -> Unit) {
    var text by remember { mutableStateOf(tag.name) }
    val fault = TagEditorRules.problem(text, tags, tag.id)
    SettingsDialog(
        title = stringResource(R.string.tagEditor_renameTitle),
        description = null,
        onClose = onClose,
        footer = {
            SettingsButton(stringResource(R.string.tagEditor_cancel), onClose)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton(stringResource(R.string.tagEditor_renameConfirm), { onRename(text) }, kind = ButtonKind.Primary, enabled = fault == null)
        },
    ) {
        SettingsField(
            stringResource(R.string.tagEditor_renameField, tag.name), text, { text = it },
            error = tagFaultText(fault, text), ime = ImeAction.Done, onDone = { if (fault == null) onRename(text) },
        )
    }
}

/**
 * Workspace settings > Tags (the web's `TagsEditor`, docs/design/tag-editor.md): the workspace's tags with their colour and how
 * many tasks carry each. Anyone who can edit adds one (name and colour); owners and admins rename, recolour and delete them.
 */
@Composable
fun TagsSection(state: AppState, actions: ShellActions) {
    val p = pal()
    val k = bodyScale()
    LaunchedEffect(state.workspaceId) { actions.account.loadTeamsAndTags() }
    // The counts come from the server; they are asked again whenever the workspace's tags change. Null: not known (yet, or offline).
    var counts by remember(state.workspaceId) { mutableStateOf<Map<String, Int>?>(null) }
    LaunchedEffect(state.workspaceId, state.tags) { actions.account.loadTagUsage { fresh -> if (fresh != null) counts = fresh } }
    val admin = MemberRules.canManage(state.workspace?.role)
    var renaming by remember { mutableStateOf<TaskTag?>(null) }
    var recoloring by remember { mutableStateOf<TaskTag?>(null) }
    var deleting by remember { mutableStateOf<TaskTag?>(null) }
    // Anyone who can edit adds a tag here (the web's "New tag"); renaming, recolouring and deleting stay with owners and admins.
    val canAdd = NewTagRules.canAdd(state.workspace?.role)
    var adding by remember { mutableStateOf(false) }
    val renameWord = stringResource(R.string.tagEditor_renameAction)
    val colourWord = stringResource(R.string.tagEditor_colourAction)
    val deleteWord = stringResource(R.string.tagEditor_deleteConfirm)
    if (canAdd) {
        Row(Modifier.fillMaxWidth().padding(bottom = 16.dp), horizontalArrangement = Arrangement.End) {
            SettingsButton(stringResource(R.string.tagEditor_new), { adding = true }, modifier = Modifier.testTag("new-tag"), icon = Ic.plus)
        }
    }
    if (state.tags.isEmpty()) {
        SettingsCard(title = stringResource(R.string.tagEditor_empty), description = stringResource(if (canAdd) R.string.tagEditor_emptyHint else R.string.tagEditor_emptyHintReadOnly)) {}
    } else {
        SettingsCard {
            for ((i, t) in state.tags.withIndex()) {
                if (i > 0) Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border))
                Row(Modifier.fillMaxWidth().height(48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.size(12.dp).background(parseHex(t.color), CircleShape))
                    WText(t.name, 14f * k, p.text, Modifier.weight(1f), weight = 500, lineHeight = 1.3f, maxLines = 1)
                    counts?.let { known ->
                        WText(tagUsedText(known[t.id] ?: 0), 12.5f * k, p.textMuted, Modifier.testTag("tag-usage-${t.id}"), lineHeight = 1.3f, maxLines = 1)
                    }
                    if (admin) {
                        val actionsLabel = stringResource(R.string.tagEditor_actions, t.name)
                        Box(Modifier.semantics { contentDescription = actionsLabel }) {
                            RowMenu(
                                listOf(
                                    MenuAction(renameWord) { renaming = t },
                                    MenuAction(colourWord) { recoloring = t },
                                    // The confirm states how many tasks lose the tag: asked fresh, so the number is current.
                                    MenuAction(deleteWord, danger = true) {
                                        actions.account.loadTagUsage { fresh ->
                                            if (fresh != null) counts = fresh
                                            deleting = t
                                        }
                                    },
                                ),
                            )
                        }
                    }
                }
            }
        }
    }
    if (adding) NewTagDialog(state.tags, { name, color -> adding = false; actions.account.createTagColored(name, color) }, { adding = false })
    renaming?.let { t ->
        RenameTagDialog(t, state.tags, { name -> renaming = null; if (TagEditorRules.clean(name) != t.name) actions.account.renameTag(t.id, name) }, { renaming = null })
    }
    recoloring?.let { t -> ColorDialog(TagEditorRules.colours, t.color, { recoloring = null; actions.account.recolorTag(t.id, it) }, { recoloring = null }) }
    deleting?.let { t ->
        val n = counts?.get(t.id) ?: 0
        ConfirmDialog(
            title = stringResource(R.string.tagEditor_deleteTitle, t.name),
            message = when (n) {
                0 -> stringResource(R.string.tagEditor_deleteNone)
                1 -> stringResource(R.string.tagEditor_deleteOne)
                else -> stringResource(R.string.tagEditor_deleteMany, n.toString())
            },
            confirmLabel = deleteWord,
            danger = true,
            onConfirm = { deleting = null; actions.account.deleteTag(t.id) },
            onClose = { deleting = null },
        )
    }
}
