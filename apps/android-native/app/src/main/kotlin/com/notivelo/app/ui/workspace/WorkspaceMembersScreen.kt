package com.notivelo.app.ui.workspace

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.InviteExtrasRules
import com.notivelo.app.data.InviteGive
import com.notivelo.app.data.MemberPolicy
import com.notivelo.app.data.MemberRules
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.asUser
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.Avatar
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.openWeb
import com.notivelo.app.ui.tappable
import com.notivelo.app.ui.tasks.PickerButton
import com.notivelo.app.ui.tasks.PickerDialog
import com.notivelo.core.InviteExtras
import com.notivelo.core.PendingInvite
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What a confirm dialog on this screen is about. */
private sealed interface Confirm {
    class Revoke(val email: String) : Confirm
    class Remove(val userId: String, val name: String) : Confirm
    object Leave : Confirm
}

/**
 * The workspace's Members screen (the web's Settings > Members, reached from the workspace menu): the invite form
 * (owners and admins), the invite link just made, the members, and the pending invites with copy, resend and revoke.
 * The core's membership policy ([AppState.memberPolicies], once read) narrows it: the roles you may give, no invites in a personal
 * workspace, no Leave where you can't, and a blocked sentence (no changes) when this sign-in can't make them.
 * Phone: full screen under a top bar with back. Tablet: the content area under a heading with a close button.
 */
@Composable
fun WorkspaceMembersScreen(state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier) {
    val p = pal()
    val m = state.membersScreen ?: return
    val ws = state.workspace
    val policy: MemberPolicy? = ws?.let { state.memberPolicies[it.id] }
    val canManage = MemberRules.canInvite(ws?.role, policy)
    val blocked = policy?.blockedReason
    val context = LocalContext.current
    var confirm by remember { mutableStateOf<Confirm?>(null) }
    Column(modifier.fillMaxSize().background(p.bg)) {
        if (phone) {
            Box(Modifier.fillMaxWidth().hairline(p.border).statusBarsPadding()) {
                Row(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(44.dp).tappable(actions::closeMembers), contentAlignment = Alignment.Center) { LIcon(Ic.chevronLeft, 22.dp, p.text2) }
                    WText("Members", 15f, p.text, Modifier.weight(1f), weight = 600, align = androidx.compose.ui.text.style.TextAlign.Center)
                    Spacer(Modifier.width(44.dp))
                }
            }
        }
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(
                Modifier.widthIn(max = 640.dp).fillMaxWidth().padding(horizontal = if (phone) 16.dp else 32.dp, vertical = if (phone) 16.dp else 28.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                if (!phone) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        WText("Members", 22f, p.text, Modifier.weight(1f), weight = 700, lineHeight = 1.3f, tracking = -0.02f)
                        Box(Modifier.size(32.dp).tappable(actions::closeMembers), contentAlignment = Alignment.Center) { LIcon(Ic.x, 18.dp, p.text2) }
                    }
                }
                WText("People in “${ws?.name ?: ""}”." + if (canManage) " Invite someone by email, or change what a member can do." else "", if (phone) 14f else 13f, p.textMuted, lineHeight = 1.4f, maxLines = 3)
                if (policy?.personal == true) WText(stringResource(R.string.members_personalNote), 13f, p.textMuted, lineHeight = 1.4f, maxLines = 4)
                else if (blocked != null) WText(blocked, 13f, p.textMuted, lineHeight = 1.4f, maxLines = 4)
                if (canManage) InviteForm(m.busy, m.sent, MemberRules.inviteRoles(ws?.role, policy), phone, actions, m.extras)
                val link = m.linkFor?.let { e -> m.links[e]?.let { e to it } }
                if (link != null) LinkBanner(link.first, link.second, phone)
                if (m.error != null) WText(m.error, 13f, p.danger, lineHeight = 1.4f, maxLines = 4)
                if (m.reauth) {
                    // The core sign-in's own failure (state.error) shows here while signed in: the sign-in screen is not on show.
                    state.error?.let { WText(it, 13f, p.danger, lineHeight = 1.4f, maxLines = 4) }
                    PickerButton(stringResource(R.string.members_signInAgain), false, enabled = !state.signingIn) {
                        actions.auth.startCoreSignIn(state.server) { url -> openWeb(context, url) }
                    }
                }
                val people = m.people
                if (people == null) {
                    if (m.error == null) WText("Loading…", 13.5f, p.textMuted)
                } else {
                    Column {
                        for (member in people.members) {
                            val me = member.id == state.user?.id
                            val changeable = MemberRules.canChange(ws?.role, state.user?.id, member.id, member.role, policy)
                            MemberRow(
                                me, member, phone, changeable && !m.busy, MemberRules.changeRoles(ws?.role, policy),
                                onRole = { actions.setMemberRole(member.id, it) },
                                onRemove = if (me) (if (MemberRules.canLeave(policy)) ({ confirm = Confirm.Leave }) else null) else if (changeable) ({ confirm = Confirm.Remove(member.id, member.name) }) else null,
                            )
                        }
                    }
                    if (people.invites.isNotEmpty()) {
                        WText("PENDING INVITES", 11.5f, p.textMuted, Modifier.padding(top = 4.dp), weight = 600, tracking = 0.04f)
                        Column {
                            for (i in people.invites) InviteRow(i, m.links[i.email], people.members.firstOrNull { it.id == i.invitedBy }?.name, canManage && !m.busy, phone, actions, { confirm = Confirm.Revoke(i.email) })
                        }
                    }
                }
            }
        }
    }
    when (val c = confirm) {
        is Confirm.Revoke -> ConfirmDialog("Revoke the invite?", "${c.email} will no longer be able to join with the link they were sent.", "Revoke", { confirm = null }) {
            confirm = null
            actions.revokeInvite(c.email)
        }
        is Confirm.Remove -> ConfirmDialog("Remove ${c.name}?", "Their open tasks will become unassigned.", "Remove", { confirm = null }) {
            confirm = null
            actions.removeMember(c.userId)
        }
        Confirm.Leave -> ConfirmDialog("Leave this workspace?", "You will lose access to its pages and tasks until someone adds you again.", "Leave", { confirm = null }) {
            confirm = null
            ws?.let { actions.account.leaveWorkspace(it.id) }
            actions.closeMembers()
        }
        null -> {}
    }
}

/**
 * The email field, the role picker and Invite; under them the Teams to add the person to and the notebooks to give them ([extras], when
 * there are any). The field and the picks clear each time an invite goes out ([sent] changes).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun InviteForm(busy: Boolean, sent: Int, roles: List<String>, phone: Boolean, actions: ShellActions, extras: InviteExtras?) {
    val p = pal()
    var email by remember { mutableStateOf("") }
    var role by remember { mutableStateOf("member") }
    var teamIds by remember { mutableStateOf(listOf<String>()) }
    var give by remember { mutableStateOf(listOf<InviteGive>()) }
    LaunchedEffect(sent) {
        if (sent > 0) {
            email = ""
            teamIds = emptyList()
            give = emptyList()
        }
    }
    val teams = extras?.teams.orEmpty()
    val notebooks = extras?.notebooks.orEmpty()
    // Only what can still be picked is sent (the lists can change under the screen).
    val pickedTeams = teamIds.filter { id -> teams.any { it.id == id } }
    val pickedNotebooks = give.filter { g -> notebooks.any { it.id == g.id } }
    val ready = !busy && MemberRules.looksLikeEmail(email)
    val send = { if (ready) actions.inviteMemberWith(email, role, pickedTeams, pickedNotebooks) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            val shape = RoundedCornerShape(8.dp)
            BasicTextField(
                value = email, onValueChange = { email = it }, singleLine = true,
                textStyle = WebType.style(if (phone) 16f else 14f, 400, 1.3f).copy(color = p.text),
                cursorBrush = SolidColor(p.text),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { send() }),
                modifier = Modifier.weight(1f).height(40.dp).background(p.bg, shape).border(1.dp, p.border, shape),
                decorationBox = { inner ->
                    Row(Modifier.fillMaxSize().padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        LIcon(Ic.mail, 15.dp, p.textMuted)
                        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                            if (email.isEmpty()) WText("Email address", if (phone) 16f else 14f, p.textPlaceholder)
                            inner()
                        }
                    }
                },
            )
            RoleButton(role, roles, roles.isNotEmpty(), { role = it })
            Box(
                Modifier.height(40.dp).background(if (ready) p.accentSolid else p.bgSubtle, RoundedCornerShape(8.dp)).then(if (ready) Modifier.tappable(send) else Modifier).padding(horizontal = 14.dp),
                contentAlignment = Alignment.Center,
            ) { WText(if (busy) "Inviting…" else "Invite", 14f, if (ready) p.textOnAccent else p.textMuted, weight = 600, lineHeight = 1f) }
        }
        if (InviteExtrasRules.offered(teams.size, notebooks.size)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (teams.isNotEmpty()) ExtrasButton(
                    Ic.usersRound, InviteExtrasRules.teamsLabel(pickedTeams.size), InviteExtrasRules.TEAMS_TITLE,
                    teams.map { Triple(it.id, it.name, it.id in pickedTeams) },
                ) { teamIds = InviteExtrasRules.toggleTeam(pickedTeams, it) }
                if (notebooks.isNotEmpty()) ExtrasButton(
                    Ic.bookOpen, InviteExtrasRules.notebooksLabel(pickedNotebooks.size), InviteExtrasRules.NOTEBOOKS_HEADING,
                    notebooks.map { n -> Triple(n.id, n.name, pickedNotebooks.any { it.id == n.id }) },
                ) { give = InviteExtrasRules.toggleNotebook(pickedNotebooks, it) }
            }
            if (pickedTeams.isNotEmpty() || pickedNotebooks.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (id in pickedTeams) {
                        val name = teams.firstOrNull { it.id == id }?.name
                        GiveChip(Ic.usersRound, InviteExtrasRules.teamChip(name), InviteExtrasRules.removeTeamLabel(name), { teamIds = InviteExtrasRules.toggleTeam(pickedTeams, id) })
                    }
                    for (g in pickedNotebooks) {
                        val name = notebooks.firstOrNull { it.id == g.id }?.name
                        GiveChip(Ic.bookOpen, InviteExtrasRules.notebookChip(name), InviteExtrasRules.removeNotebookLabel(name), { give = InviteExtrasRules.toggleNotebook(pickedNotebooks, g.id) }) {
                            GiveRole(g.role, InviteExtrasRules.accessLabel(name)) { give = InviteExtrasRules.setRole(pickedNotebooks, g.id, it) }
                        }
                    }
                }
            }
        }
        WText(MemberRules.help(role) + ".", 12.5f, p.textMuted, lineHeight = 1.4f, maxLines = 2)
    }
}

/** "Add to Teams" / "Give notebooks": a button whose menu ticks what is picked and stays open while picking (the web's `invite-extras`). */
@Composable
private fun ExtrasButton(icon: Int, label: String, heading: String, rows: List<Triple<String, String, Boolean>>, onToggle: (String) -> Unit) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    Box {
        Row(
            Modifier.height(32.dp).border(1.dp, p.border, shape).tappable { open = true }.padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            LIcon(icon, 14.dp, p.text2)
            WText(label, 13f, p.text, weight = 500, lineHeight = 1f)
        }
        DropdownMenu(open, { open = false }, containerColor = p.bgElevated, shape = RoundedCornerShape(12.dp), border = androidx.compose.foundation.BorderStroke(1.dp, p.border)) {
            WText(heading, 12f, p.textMuted, Modifier.padding(horizontal = 12.dp, vertical = 6.dp), weight = 600)
            for ((id, name, on) in rows) DropdownMenuItem(
                text = { WText(name, 15f, if (on) p.accent else p.text, weight = if (on) 600 else 400) },
                trailingIcon = { if (on) LIcon(Ic.check, 15.dp, p.accent) },
                onClick = { onToggle(id) },
            )
        }
    }
}

/** One picked Team or notebook (the web's `invite-give` chip): icon, name, for a notebook its access, and a × that takes it off. */
@Composable
private fun GiveChip(icon: Int, text: String, removeLabel: String, onRemove: () -> Unit, middle: @Composable () -> Unit = {}) {
    val p = pal()
    Row(
        Modifier.height(28.dp).background(p.bgHover, RoundedCornerShape(6.dp)).padding(start = 8.dp, end = 2.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        LIcon(icon, 12.dp, p.text2)
        WText(text, 12f, p.text2, Modifier.widthIn(max = 180.dp), weight = 500, lineHeight = 1f)
        middle()
        Box(Modifier.size(24.dp).tappable(onRemove).semantics { contentDescription = removeLabel }, contentAlignment = Alignment.Center) { LIcon(Ic.x, 12.dp, p.textMuted) }
    }
}

/** A given notebook's access (View, Edit, Manage) as the chip's own small menu (the web's `invite-give-role` select). */
@Composable
private fun GiveRole(role: String, label: String, onPick: (String) -> Unit) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    Box {
        Box(Modifier.height(24.dp).tappable { open = true }.semantics { contentDescription = label }.padding(horizontal = 3.dp), contentAlignment = Alignment.Center) {
            WText(InviteExtrasRules.roleLabel(role), 12f, p.accent, weight = 500, lineHeight = 1f)
        }
        DropdownMenu(open, { open = false }, containerColor = p.bgElevated, shape = RoundedCornerShape(12.dp), border = androidx.compose.foundation.BorderStroke(1.dp, p.border)) {
            for (r in InviteExtrasRules.roles) DropdownMenuItem(
                text = { WText(InviteExtrasRules.roleLabel(r), 15f, if (r == role) p.accent else p.text, weight = if (r == role) 600 else 400) },
                onClick = { open = false; onPick(r) },
            )
        }
    }
}

/** A role as a button with its menu (the web's select). */
@Composable
private fun RoleButton(role: String, roles: List<String>, enabled: Boolean, onPick: (String) -> Unit, height: Dp = 40.dp) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    Box {
        Row(
            Modifier.height(height).border(1.dp, p.border, shape).then(if (enabled) Modifier.tappable { open = true } else Modifier).padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            WText(MemberRules.label(role), 14f, p.text, weight = 500, lineHeight = 1f)
            if (enabled) LIcon(Ic.chevronDown, 14.dp, p.textMuted)
        }
        DropdownMenu(open, { open = false }, containerColor = p.bgElevated, shape = RoundedCornerShape(12.dp), border = androidx.compose.foundation.BorderStroke(1.dp, p.border)) {
            for (r in roles) DropdownMenuItem(
                text = { WText(MemberRules.label(r), 15f, if (r == role) p.accent else p.text, weight = if (r == role) 600 else 400) },
                onClick = { open = false; onPick(r) },
            )
        }
    }
}

/** The link of the invite just made (shown once by the server): kept so it can be copied and sent by hand. */
@Composable
private fun LinkBanner(email: String, url: String, phone: Boolean) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Column(Modifier.fillMaxWidth().background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        WText("Invite link for $email:", 12.5f, p.textMuted)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            WText(url, 12f, p.text2, Modifier.weight(1f), maxLines = 2)
            CopyLink(url, phone)
        }
    }
}

@Composable
private fun CopyLink(url: String, phone: Boolean) {
    val p = pal()
    val clipboard = LocalClipboardManager.current
    var copied by remember(url) { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier.height(32.dp).background(p.bgElevated, shape).border(1.dp, p.border, shape)
            .tappable { clipboard.setText(AnnotatedString(url)); copied = true }.padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        LIcon(if (copied) Ic.check else Ic.copy, 14.dp, p.text)
        WText(if (copied) "Copied" else "Copy link", 13f, p.text, weight = 500, lineHeight = 1f)
    }
}

/** One member: avatar, name ("(you)"), email, the role (a picker when [editable]) and remove / leave. Also Settings > Workspaces > People. */
@Composable
internal fun MemberRow(
    isMe: Boolean, member: com.notivelo.core.WorkspaceMember, phone: Boolean, editable: Boolean, roles: List<String>,
    onRole: (String) -> Unit, onRemove: (() -> Unit)?,
) {
    val p = pal()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).hairline(p.border).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Avatar(member.asUser(), 32.dp)
        Column(Modifier.weight(1f)) {
            Row {
                WText(member.name, if (phone) 15f else 14f, p.text, Modifier.weight(1f, fill = false), weight = 500)
                if (isMe) WText(" (you)", if (phone) 15f else 14f, p.textMuted)
            }
            // Someone in the organisation without a Notivelo account yet: no address to show.
            WText(if (member.email.isEmpty()) stringResource(R.string.members_noAccount) else member.email, if (phone) 13f else 12f, p.textMuted)
        }
        if (editable) RoleButton(member.role, roles, true, onRole, height = 32.dp) else RoleChip(member.role)
        if (onRemove != null) IconAction(if (isMe) Ic.logOut else Ic.userMinus, onRemove)
    }
}

@Composable
private fun RoleChip(role: String) {
    val p = pal()
    Box(Modifier.background(p.bgSubtle, RoundedCornerShape(999.dp)).border(1.dp, p.border, RoundedCornerShape(999.dp)).padding(horizontal = 9.dp, vertical = 3.dp)) {
        WText(role, 12f, p.text2, lineHeight = 1.2f)
    }
}

@Composable
private fun InviteRow(i: PendingInvite, link: String?, by: String?, enabled: Boolean, phone: Boolean, actions: ShellActions, onRevoke: () -> Unit) {
    val p = pal()
    val now = LocalNow.current
    val expires = i.expiresAt?.let { runCatching { Instant.parse(it) }.getOrNull() }
    val expired = expires != null && expires.isBefore(now)
    val clipboard = LocalClipboardManager.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).hairline(p.border).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.size(32.dp).background(p.bgSubtle, CircleShape), contentAlignment = Alignment.Center) { LIcon(Ic.mail, 15.dp, p.textMuted) }
        Column(Modifier.weight(1f)) {
            WText(i.email, if (phone) 15f else 14f, p.text)
            val until = expires?.atZone(ZoneId.systemDefault())?.let { DateTimeFormatter.ofPattern("d MMM", Locale.UK).format(it) }
            WText(
                (if (expired) "Invite expired" else "Invited as ${i.role}") + (if (by != null) " by $by" else "") + (if (until != null && !expired) " · link valid until $until" else ""),
                if (phone) 13f else 12f, p.textMuted, lineHeight = 1.35f, maxLines = 2,
            )
        }
        if (enabled) {
            if (link != null) IconAction(Ic.copy) { clipboard.setText(AnnotatedString(link)) }
            IconAction(Ic.rotateCw) { actions.resendInvite(i.email) }
            IconAction(Ic.trash, onClick = onRevoke)
        }
    }
}

@Composable
private fun IconAction(icon: Int, onClick: () -> Unit) {
    Box(Modifier.size(36.dp).tappable(onClick), contentAlignment = Alignment.Center) { LIcon(icon, 17.dp, pal().text2) }
}

/** A small modal asking before something is undone for someone else (the web's `confirmDialog`). */
@Composable
internal fun ConfirmDialog(title: String, message: String, confirmLabel: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    val p = pal()
    PickerDialog(title, onDismiss) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            WText(message, 14f, p.text2, lineHeight = 1.45f, maxLines = 5)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Spacer(Modifier.weight(1f))
                PickerButton("Cancel", false, onClick = onDismiss)
                PickerButton(confirmLabel, true, onClick = onConfirm)
            }
        }
    }
}
