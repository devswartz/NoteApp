package com.notivelo.app.ui.workspace

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.MemberRules
import com.notivelo.app.data.SettingsSection
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.InitialTile
import com.notivelo.app.ui.WorkspaceIcon
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.ConfirmDialog
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsCard
import com.notivelo.app.ui.settings.bodyScale
import com.notivelo.app.ui.tappable
import com.notivelo.core.AdminNotebook
import com.notivelo.core.GrantPrincipalKind
import com.notivelo.core.GrantRole
import com.notivelo.core.Workspace

/** What Settings > Workspaces says (the web's `WorkspacesSection`). */
internal object WorkspacesText {
    const val FOOTER_START = "Notebooks and tasks from every workspace show up together. The default workspace is where new notebooks and tasks go unless you pick another one. Quiet hours and reminders are in "
    const val ADMIN_ONLY = "Only owners and admins see every notebook in the workspace. Your notebooks are in the notebook list."
    const val NOTEBOOKS_HELP = "Every notebook in this workspace and who owns it. You see that a notebook exists, not what is in it, unless it is shared with you. Take over one nobody can manage."

    fun summary(role: String, notebooks: Int) = MemberRules.label(role) + " · " + notebooks + if (notebooks == 1) " notebook" else " notebooks"

    /** "Owner: Bob · 3 with access" (no owner part when the creator isn't a known member). */
    fun access(owner: String?, nb: AdminNotebook): String {
        val who = when {
            nb.grants.any { it.principalKind == GrantPrincipalKind.WORKSPACE } -> "Everyone in the workspace"
            else -> "${nb.grants.size} with access"
        }
        return listOfNotNull(owner?.let { "Owner: $it" }, who, if (nb.inTrash) "In Trash" else null).joinToString(" · ")
    }

    /** Nobody can manage it: an owner or admin may take it over. */
    fun canTakeOver(myRole: String?, nb: AdminNotebook) = MemberRules.canManage(myRole) && nb.grants.none { it.role == GrantRole.MANAGE }
}

/**
 * Settings > Workspaces (unified workspaces, phase 5; `settings-workspaces-mobile.png`, `settings-workspace-detail-mobile.png`):
 * the workspaces you're in with the default one, New / Import / Join; one open (`state.unified.settingsWs`, the focused workspace)
 * shows its header, Activity and Trash, and the People, Teams, Tags, Notebooks and General tabs. "‹ Workspaces" (and the system back) goes back to the list.
 */
@Composable
fun SettingsWorkspacesSection(state: AppState, actions: ShellActions, phone: Boolean) {
    val openId = state.unified.settingsWs
    val ws = state.workspaceNamed(openId)
    // The open workspace went (left, deleted): back to the list.
    if (openId != null && ws == null) LaunchedEffect(openId) { actions.unified.closeWorkspace() }
    // The icons, colours and the order as the account has them now.
    LaunchedEffect(Unit) { actions.account.refreshWorkspaceLooks() }
    // The look shots have no activity to back out of.
    if (LocalOnBackPressedDispatcherOwner.current != null) {
        BackHandler(enabled = openId != null) { actions.unified.closeWorkspace() }
    }
    if (ws != null) WorkspaceDetail(state, ws, actions, phone) else WorkspaceList(state, actions, phone)
}

// The list ----------------------------------------------------------------------------------------------------

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WorkspaceList(state: AppState, actions: ShellActions, phone: Boolean) {
    val p = pal()
    val k = bodyScale()
    val busy = state.account.workspace.data != null
    val import = importPicker(actions)
    var leaving by remember { mutableStateOf<Workspace?>(null) }
    FlowRow(
        Modifier.fillMaxWidth().padding(bottom = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        SettingsButton("New workspace", { actions.account.newWorkspaceDialog(true) }, kind = ButtonKind.Primary, icon = Ic.plus)
        SettingsButton(BackupText.importLabel(state.account.workspace.data == "import"), import, icon = Ic.upload, enabled = !busy)
        SettingsButton("Join with invite link", { actions.extras.openJoin(null) }, icon = Ic.link2)
    }
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.fillMaxWidth().background(p.bgElevated, shape).border(1.dp, p.border, shape).clip(shape)) {
        state.workspaces.forEachIndexed { i, w ->
            val count = state.workspaceTrees.firstOrNull { it.workspace.id == w.id }?.tree?.notebooks?.size ?: 0
            WorkspaceRow(
                w, count, w.id == state.defaultWorkspaceId, phone,
                onOpen = { actions.unified.openWorkspace(w.id, WsTab.People) },
                onDefault = { actions.setDefaultWorkspace(w.id) },
                menu = listOfNotNull(
                    WsMenuAction("Open") { actions.unified.openWorkspace(w.id, WsTab.People) },
                    if (w.id != state.defaultWorkspaceId) WsMenuAction("Make default") { actions.setDefaultWorkspace(w.id) } else null,
                    WsMenuAction("Activity") { openOld(actions, w.id, SettingsSection.Activity) },
                    WsMenuAction("Trash") { openOld(actions, w.id, SettingsSection.Trash) },
                    if (state.workspaces.size > 1 && i > 0) WsMenuAction("Move up") { actions.account.moveWorkspace(w.id, -1) } else null,
                    if (state.workspaces.size > 1 && i < state.workspaces.size - 1) WsMenuAction("Move down") { actions.account.moveWorkspace(w.id, 1) } else null,
                    if (w.role != "owner" && MemberRules.canLeave(state.memberPolicies[w.id])) WsMenuAction("Leave workspace", danger = true) { leaving = w } else null,
                ),
            )
            if (i < state.workspaces.size - 1) Box(Modifier.fillMaxWidth().height(1.dp).background(p.border))
        }
    }
    val link = buildAnnotatedString {
        append(WorkspacesText.FOOTER_START)
        withLink(
            LinkAnnotation.Clickable("notifications", TextLinkStyles(SpanStyle(color = p.accent))) { actions.openSettingsSection(SettingsSection.Notifications) },
        ) { append("Notifications") }
        append(".")
    }
    BasicText(link, Modifier.padding(start = 4.dp, end = 4.dp, top = 16.dp), style = WebType.style(13f * k, 400, 1.5f).copy(color = p.textMuted))
    leaving?.let { w ->
        ConfirmDialog(
            title = "Leave “${w.name}”?",
            message = "You lose access to everything in it unless someone invites you again.",
            confirmLabel = "Leave",
            danger = true,
            onConfirm = {
                leaving = null
                actions.account.leaveWorkspace(w.id)
            },
            onClose = { leaving = null },
        )
    }
}

/** Activity and Trash still live in the workspace's own settings: focus the workspace, then open them there. */
private fun openOld(actions: ShellActions, workspaceId: String, section: SettingsSection) {
    actions.unified.openWorkspace(workspaceId, WsTab.People)
    actions.account.openWorkspaceSettings(section)
}

@Composable
private fun WorkspaceRow(
    w: Workspace, notebooks: Int, isDefault: Boolean, phone: Boolean,
    onOpen: () -> Unit, onDefault: () -> Unit, menu: List<WsMenuAction>,
) {
    val p = pal()
    val k = bodyScale()
    Row(
        Modifier.fillMaxWidth().heightIn(min = if (phone) 72.dp else 60.dp).tappable(onOpen).padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        WorkspaceIcon(w.id, 30.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            WText(w.name, 15f * k, p.text, weight = 600, lineHeight = 1.3f)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                WText(WorkspacesText.summary(w.role, notebooks), 13f * k, p.textMuted, Modifier.weight(1f, fill = false), lineHeight = 1.3f)
                if (isDefault) {
                    Box(Modifier.background(p.accentSoft, RoundedCornerShape(999.dp)).padding(horizontal = 8.dp, vertical = 2.dp)) {
                        WText("Default", 12f * k, p.accent, weight = 500, lineHeight = 1.3f)
                    }
                }
            }
        }
        DefaultRadio(isDefault, onDefault)
        WsRowMenu(menu)
        LIcon(Ic.chevronRight, 16.dp, p.textMuted)
    }
}

/** The "Default" radio: an accent ring with a dot when chosen. */
@Composable
private fun DefaultRadio(on: Boolean, onPick: () -> Unit) {
    val p = pal()
    Box(Modifier.size(40.dp).tappable(onPick), contentAlignment = Alignment.Center) {
        Box(
            Modifier.size(20.dp).border(if (on) 2.dp else 1.5.dp, if (on) p.accent else p.borderStrong, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (on) Box(Modifier.size(10.dp).background(p.accent, CircleShape))
        }
    }
}

private class WsMenuAction(val label: String, val danger: Boolean = false, val run: () -> Unit)

/** The row's ⋯ menu. */
@Composable
private fun WsRowMenu(items: List<WsMenuAction>) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    Box {
        Box(Modifier.size(36.dp).tappable { open = true }, contentAlignment = Alignment.Center) { LIcon(Ic.ellipsis, 18.dp, p.text2) }
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            containerColor = p.bgElevated,
            shape = RoundedCornerShape(12.dp),
            border = BorderStroke(1.dp, p.border),
        ) {
            for (a in items) {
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

/** Import from export…: a picked .zip becomes a new workspace (as in General > Backup and import). Inert in the look shots. */
@Composable
private fun importPicker(actions: ShellActions): () -> Unit {
    val context = LocalContext.current
    return if (LocalActivityResultRegistryOwner.current == null) {
        val inert: () -> Unit = {}
        inert
    } else {
        val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
            if (uri == null) return@rememberLauncherForActivityResult
            val bytes = try {
                context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            } catch (e: Exception) {
                null
            }
            if (bytes != null) actions.account.importWorkspaceData(bytes)
        }
        val open: () -> Unit = { picker.launch("application/zip") }
        open
    }
}

// One workspace -----------------------------------------------------------------------------------------------

@Composable
private fun WorkspaceDetail(state: AppState, ws: Workspace, actions: ShellActions, phone: Boolean) {
    val p = pal()
    val k = bodyScale()
    val tab = state.unified.tab
    Row(
        Modifier.heightIn(min = 36.dp).tappable { actions.unified.closeWorkspace() }.padding(end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        LIcon(Ic.chevronLeft, 18.dp, p.accent)
        WText("Workspaces", 15f * k, p.accent, weight = 500, lineHeight = 1.2f)
    }
    Box(Modifier.height(16.dp))
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        WorkspaceIcon(ws.id, 44.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            WText(ws.name, 22f, p.text, weight = 700, tracking = -0.02f, lineHeight = 1.25f, maxLines = 2)
            WText(MemberRules.label(ws.role), 14f * k, p.textMuted, lineHeight = 1.3f)
        }
    }
    Box(Modifier.height(16.dp))
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        SettingsButton("Activity", { actions.account.openWorkspaceSettings(SettingsSection.Activity) }, Modifier.weight(1f), icon = Ic.activity)
        SettingsButton("Trash", { actions.account.openWorkspaceSettings(SettingsSection.Trash) }, Modifier.weight(1f), icon = Ic.trash)
    }
    Box(Modifier.height(20.dp))
    TabRow(tab) { actions.unified.setTab(it) }
    Box(Modifier.height(20.dp))
    when (tab) {
        WsTab.People -> PeopleTab(state, ws, actions, phone)
        WsTab.Teams -> TeamsSection(state, actions)
        WsTab.Tags -> TagsSection(state, actions)
        WsTab.Notebooks -> NotebooksTab(state, ws, actions)
        WsTab.General -> WorkspaceGeneralSection(state, actions)
    }
}

/** The tabs (scrolling sideways on a narrow phone); the active one is underlined in the accent. */
@Composable
private fun TabRow(active: WsTab, onPick: (WsTab) -> Unit) {
    val p = pal()
    val k = bodyScale()
    Box(Modifier.fillMaxWidth().hairline(p.border)) {
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            for (t in WsTab.entries) {
                val on = t == active
                Column(Modifier.width(IntrinsicSize.Max).tappable { onPick(t) }, horizontalAlignment = Alignment.CenterHorizontally) {
                    WText(t.title, 15f * k, if (on) p.text else p.textMuted, Modifier.padding(horizontal = 14.dp, vertical = 10.dp), weight = if (on) 600 else 500, lineHeight = 1.2f)
                    Box(Modifier.fillMaxWidth().height(2.dp).background(if (on) p.accent else Color.Transparent))
                }
            }
        }
    }
}

/**
 * People: the workspace's members as the app knows them, and the Members screen (invites, roles, removing) behind a button —
 * that screen loads and writes people only while it is the screen on show.
 */
@Composable
private fun PeopleTab(state: AppState, ws: Workspace, actions: ShellActions, phone: Boolean) {
    val p = pal()
    val k = bodyScale()
    val canManage = MemberRules.canManage(ws.role)
    val members = state.membersIn(ws.id)
    SettingsCard(
        description = "People in “${ws.name}”." + if (canManage) " Invite someone by email, or change what a member can do." else "",
    ) {
        SettingsButton(if (canManage) "Manage people and invites" else "See people", { actions.openMembers() }, icon = if (canManage) Ic.userPlus else Ic.users)
        if (members.isNotEmpty()) {
            Box(Modifier.height(12.dp))
            Column {
                for (m in members) {
                    MemberRow(m.id == state.user?.id, m, phone, false, emptyList(), onRole = {}, onRemove = null)
                }
            }
        } else {
            Box(Modifier.height(12.dp))
            WText("Open the people list to see who is in this workspace.", 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 2)
        }
    }
}

/** Notebooks (owners and admins): every notebook of the workspace, its owner and how many have access; Take over when nobody can manage it. */
@Composable
private fun NotebooksTab(state: AppState, ws: Workspace, actions: ShellActions) {
    val p = pal()
    val k = bodyScale()
    val u = state.unified
    if (!MemberRules.canManage(ws.role)) {
        SettingsCard { WText(WorkspacesText.ADMIN_ONLY, 13f * k, p.textMuted, lineHeight = 1.45f, maxLines = 4) }
        return
    }
    LaunchedEffect(ws.id) { if (u.adminNotebooks == null && !u.adminLoading) actions.unified.loadAdminNotebooks() }
    SettingsCard(description = WorkspacesText.NOTEBOOKS_HELP) {
        if (u.adminError != null) {
            WText(u.adminError, 13f * k, p.danger, Modifier.padding(bottom = 10.dp), lineHeight = 1.4f, maxLines = 4)
            if (u.adminNotebooks == null) SettingsButton("Try again", { actions.unified.loadAdminNotebooks() }, enabled = !u.adminLoading)
        }
        val list = u.adminNotebooks
        if (list == null) {
            if (u.adminError == null) WText("Loading…", 13f * k, p.textMuted)
        } else if (list.isEmpty()) {
            WText("No notebooks yet.", 13f * k, p.textMuted)
        } else {
            val members = state.membersIn(ws.id)
            Column {
                for (nb in list) {
                    val owner = if (nb.mine) "you" else members.firstOrNull { it.id == nb.createdBy }?.name
                    NotebookRow(nb, WorkspacesText.access(owner, nb), WorkspacesText.canTakeOver(ws.role, nb), u.adminBusy) { actions.unified.takeOver(nb.id) }
                }
            }
        }
    }
}

@Composable
private fun NotebookRow(nb: AdminNotebook, line: String, takeOver: Boolean, busy: String?, onTakeOver: () -> Unit) {
    val p = pal()
    val k = bodyScale()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).hairline(p.border).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        InitialTile(nb.name, parseHex(nb.color), 28.dp, 7.dp, 13f)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            WText(nb.name.ifBlank { "Untitled notebook" }, 14f * k, p.text, weight = 500, lineHeight = 1.3f)
            WText(line, 12.5f * k, p.textMuted, lineHeight = 1.35f, maxLines = 2)
        }
        if (takeOver) {
            Box(Modifier.width(4.dp))
            SettingsButton(if (busy == nb.id) "Taking over…" else "Take over", onTakeOver, enabled = busy == null)
        }
    }
}
