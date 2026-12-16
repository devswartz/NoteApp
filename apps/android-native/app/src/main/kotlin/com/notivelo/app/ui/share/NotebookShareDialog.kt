package com.notivelo.app.ui.share

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.Unified
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.initialsColor
import com.notivelo.app.look.initialsOf
import com.notivelo.app.look.pal
import com.notivelo.app.look.parseHex
import com.notivelo.app.ui.TABLET_MIN_WIDTH
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.tappable
import com.notivelo.app.ui.workspace.NotebookShareState
import com.notivelo.app.ui.workspace.grantKey
import com.notivelo.core.GrantPrincipalKind
import com.notivelo.core.GrantRole
import com.notivelo.core.NotebookGrant
import com.notivelo.core.TaskTeam
import com.notivelo.core.WorkspaceMember

/** The roles a grant can have, in the pickers' order. */
private val Roles = listOf(GrantRole.VIEW, GrantRole.EDIT, GrantRole.MANAGE)

/**
 * The notebook Share dialog (unified workspaces): the people, Teams and everyone in the workspace who can open the notebook, each with
 * View / Edit / Manage. Every change is sent at once, so there is only Done. A bottom sheet on a phone, a centred card on a tablet.
 */
@Composable
fun NotebookShareDialog(state: AppState, actions: ShellActions) {
    val s = state.unified.share ?: return
    val u = actions.unified
    val p = pal()
    val config = LocalConfiguration.current
    val phone = config.screenWidthDp < TABLET_MIN_WIDTH
    val shape = if (phone) RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp) else RoundedCornerShape(12.dp)
    Dialog(onDismissRequest = { u.closeShare() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().tappable { u.closeShare() }, contentAlignment = if (phone) Alignment.BottomCenter else Alignment.Center) {
            Column(
                Modifier
                    .then(if (phone) Modifier.fillMaxWidth() else Modifier.widthIn(max = 480.dp).fillMaxWidth(0.9f))
                    .heightIn(max = (config.screenHeightDp * 0.88f).dp)
                    .tappable { }
                    .background(p.bgElevated, shape)
                    .border(1.dp, p.border, shape)
                    .padding(20.dp)
                    .testTag("nb-share"),
            ) {
                Row(verticalAlignment = Alignment.Top) {
                    WText("Share “${s.notebookName}”", 17f, p.text, Modifier.weight(1f).padding(top = 2.dp), weight = 600, lineHeight = 1.3f, maxLines = 2)
                    Box(Modifier.size(32.dp).tappable { u.closeShare() }.testTag("nb-share-close"), contentAlignment = Alignment.Center) {
                        LIcon(Ic.x, 18.dp, p.textMuted)
                    }
                }
                val where = "In ${s.workspaceName}. Only the people, Teams and everyone listed here can open it."
                WText(
                    if (s.justCreated) "Notebook created. Choose who else can open it. $where" else where,
                    14f, p.textMuted, Modifier.padding(top = 4.dp, bottom = 14.dp), lineHeight = 1.45f, maxLines = 5,
                )
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                    when {
                        s.failed -> {}
                        !s.loaded -> WText("Loading…", 13f, p.textMuted, Modifier.padding(vertical = 8.dp))
                        else -> ShareBody(s, state, actions, phone)
                    }
                    if (s.error != null) WText(s.error, 13f, p.danger, Modifier.padding(top = 10.dp), lineHeight = 1.4f, maxLines = 4)
                }
                Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                    if (s.busy != null) {
                        CircularProgressIndicator(Modifier.size(16.dp).testTag("nb-share-busy"), color = p.textMuted, strokeWidth = 2.dp)
                        Box(Modifier.padding(start = 12.dp))
                    }
                    SettingsButton("Done", { u.closeShare() }, kind = ButtonKind.Primary, modifier = Modifier.testTag("nb-share-done"))
                }
            }
        }
    }
}

/** The add field with its role, the matches, the grant rows and "Everyone in …". */
@Composable
private fun ShareBody(s: NotebookShareState, state: AppState, actions: ShellActions, phone: Boolean) {
    val p = pal()
    val u = actions.unified
    val busy = s.busy != null
    val me = state.user?.id
    var query by rememberSaveable(s.notebookId) { mutableStateOf("") }
    var pick by rememberSaveable(s.notebookId) { mutableStateOf(GrantRole.EDIT) }
    val people = s.candidates?.people.orEmpty()
    val teams = s.candidates?.teams.orEmpty()
    val granted = remember(s.grants) { s.grants.map { grantKey(it.principalKind, it.principalId) }.toSet() }
    val q = query.trim().lowercase()
    val foundPeople: List<WorkspaceMember> = if (q.isEmpty()) emptyList() else people.filter {
        grantKey(GrantPrincipalKind.USER, it.id) !in granted && (it.name.lowercase().contains(q) || it.email.lowercase().contains(q))
    }.take(8)
    val foundTeams: List<TaskTeam> = if (q.isEmpty()) emptyList() else teams.filter {
        grantKey(GrantPrincipalKind.TEAM, it.id) !in granted && it.name.lowercase().contains(q)
    }.take(8)

    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        SearchField(query, { query = it }, !busy, phone, Modifier.weight(1f))
        RoleSelect(Unified.roleLabel(pick), Roles.map { r -> Unified.roleLabel(r) to { pick = r } }, true, phone, "nb-share-pick-role")
    }
    if (q.isNotEmpty()) {
        val shape = RoundedCornerShape(10.dp)
        Column(Modifier.fillMaxWidth().padding(top = 8.dp).border(1.dp, p.border, shape).padding(6.dp)) {
            if (foundPeople.isEmpty() && foundTeams.isEmpty()) {
                WText(if (s.candidates == null) "Loading people…" else "No one found", 13f, p.textMuted, Modifier.padding(horizontal = 8.dp, vertical = 10.dp))
            }
            for (m in foundPeople) {
                MatchRow(
                    { PersonAvatar(m.name, m.color, 36.dp) }, m.name, m.email,
                    Modifier.tappable { if (!busy) { u.grant(GrantPrincipalKind.USER, m.id, pick); query = "" } }.testTag("nb-share-add-${m.id}"),
                )
            }
            for (t in foundTeams) {
                MatchRow(
                    { TeamTile(t.color, 36.dp) }, t.name, teamLine(t),
                    Modifier.tappable { if (!busy) { u.grant(GrantPrincipalKind.TEAM, t.id, pick); query = "" } }.testTag("nb-share-add-team-${t.id}"),
                )
            }
        }
    }

    Box(Modifier.padding(top = 10.dp))
    for (g in s.grants) {
        if (g.principalKind == GrantPrincipalKind.WORKSPACE) continue
        GrantRow(g, s, people, teams, me, state, actions, phone)
    }

    Box(Modifier.padding(vertical = 8.dp).fillMaxWidth().height(1.dp).background(p.border))
    val everyone = s.grants.firstOrNull { it.principalKind == GrantPrincipalKind.WORKSPACE }
    val wsKey = grantKey(GrantPrincipalKind.WORKSPACE, s.workspaceId)
    Row(
        Modifier.fillMaxWidth().padding(vertical = 6.dp).alpha(if (s.busy == wsKey) 0.5f else 1f).testTag("nb-share-everyone"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(36.dp).background(p.bgActive, CircleShape), contentAlignment = Alignment.Center) { LIcon(Ic.globe, 18.dp, p.accent) }
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            WText("Everyone in ${s.workspaceName}", 14.5f, p.text, weight = 500)
            WText("Every member, including people who join later", 12.5f, p.textMuted)
        }
        RoleSelect(
            everyone?.let { Unified.roleLabel(it.role) } ?: "No access",
            listOf<Pair<String, () -> Unit>>("No access" to { if (everyone != null) u.removeGrant(GrantPrincipalKind.WORKSPACE, s.workspaceId) }) +
                Roles.map { r -> Unified.roleLabel(r) to { if (everyone?.role != r) u.grant(GrantPrincipalKind.WORKSPACE, s.workspaceId, r) } },
            !busy, phone, "nb-share-everyone-role",
        )
        // Lines the dropdown up with the rows above, which end with an X.
        Box(Modifier.size(36.dp))
    }
}

/** One person's or Team's access: avatar, name (and email or member count), role, remove. */
@Composable
private fun GrantRow(
    g: NotebookGrant,
    s: NotebookShareState,
    people: List<WorkspaceMember>,
    teams: List<TaskTeam>,
    me: String?,
    state: AppState,
    actions: ShellActions,
    phone: Boolean,
) {
    val p = pal()
    val u = actions.unified
    val busy = s.busy != null
    val key = grantKey(g.principalKind, g.principalId)
    val team = g.principalKind == GrantPrincipalKind.TEAM
    val person = if (team) null else people.firstOrNull { it.id == g.principalId }
    val t = if (team) teams.firstOrNull { it.id == g.principalId } else null
    val isMe = !team && g.principalId == me
    val name = g.name?.takeIf { it.isNotBlank() } ?: person?.name ?: t?.name ?: (if (isMe) state.user?.name else null) ?: if (team) "Team" else "Someone"
    val notes = listOfNotNull(if (isMe) "you" else null, if (!team && s.createdBy == g.principalId) "owner" else null)
    val sub = if (team) t?.let { teamLine(it) } ?: "Team" else person?.email ?: (if (isMe) state.user?.email else null).orEmpty()
    Row(
        Modifier.fillMaxWidth().padding(vertical = 6.dp).alpha(if (s.busy == key) 0.5f else 1f).testTag("nb-share-grant-$key"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (team) TeamTile(t?.color, 36.dp)
        else PersonAvatar(name, person?.color ?: (if (isMe) state.user?.color else null), 36.dp)
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                WText(name, 14.5f, p.text, Modifier.weight(1f, fill = false), weight = 500)
                if (notes.isNotEmpty()) WText(" (${notes.joinToString(", ")})", 14.5f, p.textMuted)
            }
            if (sub.isNotEmpty()) WText(sub, 12.5f, p.textMuted)
        }
        RoleSelect(
            Unified.roleLabel(g.role),
            Roles.map { r -> Unified.roleLabel(r) to { if (g.role != r) u.grant(g.principalKind, g.principalId, r) } },
            !busy, phone, "nb-share-role-$key",
        )
        Box(
            Modifier.size(36.dp).then(if (busy) Modifier else Modifier.tappable { u.removeGrant(g.principalKind, g.principalId) }).testTag("nb-share-remove-$key"),
            contentAlignment = Alignment.Center,
        ) { LIcon(Ic.x, 16.dp, p.textMuted) }
    }
}

/** "Team · 3 people". */
private fun teamLine(t: TaskTeam): String {
    val n = t.memberIds.size
    return "Team · $n ${if (n == 1) "person" else "people"}"
}

/** A match under the add field. */
@Composable
private fun MatchRow(leading: @Composable () -> Unit, name: String, sub: String, modifier: Modifier) {
    val p = pal()
    Row(modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        leading()
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            WText(name, 14.5f, p.text, weight = 500)
            if (sub.isNotEmpty()) WText(sub, 12.5f, p.textMuted)
        }
    }
}

/** A person's avatar: their colour, initials in white or black (whichever contrasts). */
@Composable
private fun PersonAvatar(name: String, color: String?, size: androidx.compose.ui.unit.Dp) {
    val bg = parseHex(color ?: "#6366f1")
    Box(Modifier.size(size).background(bg, CircleShape), contentAlignment = Alignment.Center) {
        WText(initialsOf(name), size.value * 0.4f, initialsColor(bg), weight = 600, lineHeight = 1f, tracking = -0.02f)
    }
}

/** A Team: the users icon on a rounded square in the Team's colour. */
@Composable
private fun TeamTile(color: String?, size: androidx.compose.ui.unit.Dp) {
    Box(Modifier.size(size).background(parseHex(color ?: "#6366f1"), RoundedCornerShape(8.dp)), contentAlignment = Alignment.Center) {
        LIcon(Ic.users, size * 0.5f, Color.White)
    }
}

/** "Add people or Teams": the web's `.input` with a search icon. */
@Composable
private fun SearchField(value: String, onChange: (String) -> Unit, enabled: Boolean, phone: Boolean, modifier: Modifier) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    BasicTextField(
        value = value,
        onValueChange = onChange,
        enabled = enabled,
        singleLine = true,
        textStyle = WebType.style(if (phone) 16f else 14f, 400, 1.3f).copy(color = if (enabled) p.text else p.textMuted),
        cursorBrush = SolidColor(p.text),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        modifier = modifier
            .height(if (phone) 44.dp else 34.dp)
            .background(if (enabled) p.bg else p.bgSubtle, shape)
            .border(1.dp, p.border, shape)
            .testTag("nb-share-query"),
        decorationBox = { inner ->
            Row(Modifier.fillMaxSize().padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                LIcon(Ic.search, 16.dp, p.textMuted)
                Box(Modifier.weight(1f).padding(start = 8.dp), contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) WText("Add people or Teams", if (phone) 16f else 14f, p.textPlaceholder)
                    inner()
                }
            }
        },
    )
}

/** A select (`.input` with a chevron) that opens a menu of [options] (label, what picking it does). */
@Composable
private fun RoleSelect(label: String, options: List<Pair<String, () -> Unit>>, enabled: Boolean, phone: Boolean, tag: String) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier
                .height(if (phone) 44.dp else 34.dp)
                .widthIn(min = if (phone) 104.dp else 92.dp)
                .alpha(if (enabled) 1f else 0.5f)
                .background(p.bg, shape)
                .border(1.dp, p.border, shape)
                .then(if (enabled) Modifier.tappable { open = true } else Modifier)
                .padding(start = 12.dp, end = 10.dp)
                .testTag(tag),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            WText(label, if (phone) 15f else 14f, p.text, Modifier.padding(end = 8.dp))
            LIcon(Ic.chevronDown, 14.dp, p.text2)
        }
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            containerColor = p.bgElevated,
            shape = RoundedCornerShape(12.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, p.border),
        ) {
            for ((text, run) in options) {
                DropdownMenuItem(
                    text = { WText(text, 14f, if (text == label) p.accent else p.text, weight = if (text == label) 500 else 400) },
                    onClick = {
                        open = false
                        run()
                    },
                )
            }
        }
    }
}
