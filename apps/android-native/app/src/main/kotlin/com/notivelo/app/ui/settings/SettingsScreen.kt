package com.notivelo.app.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.SettingsSection
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.tappable

private val SettingsSection.icon: Int
    get() = when (this) {
        SettingsSection.Profile -> Ic.user
        SettingsSection.Workspaces -> Ic.layers
        SettingsSection.Appearance -> Ic.palette
        SettingsSection.Security -> Ic.lock
        SettingsSection.Notifications -> Ic.bell
        SettingsSection.ConnectedApps -> Ic.plug
        SettingsSection.Shortcuts -> Ic.keyboard
        SettingsSection.General -> Ic.buildingComplex
        SettingsSection.Teams -> Ic.usersRound
        SettingsSection.Tags -> Ic.tag
        SettingsSection.Trash -> Ic.trash
        SettingsSection.Activity -> Ic.activity
        SettingsSection.About -> Ic.info
        SettingsSection.AdminStats -> Ic.monitor
    }


/**
 * Settings (LOOK.md 4.x, `Settings.tsx`, `settings.png`): on a tablet the section nav (200 wide) beside the section
 * (max 680); on a phone a list of sections, then one section per screen with a back arrow.
 */
@Composable
fun SettingsScreen(state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier) {
    val open = state.settings ?: return
    LaunchedEffect(open.workspace) { if (!open.workspace) actions.account.checkServerAdmin() }
    open.trashedPage?.let { t ->
        com.notivelo.app.ui.page.TrashedPageScreen(state, t, actions.account, phone, modifier)
        return
    }
    if (phone) PhoneSettings(state, open.section, actions, modifier) else TabletSettings(state, open.section ?: SettingsSection.of(open.workspace).first(), actions, modifier)
}

@Composable
private fun TabletSettings(state: AppState, section: SettingsSection, actions: ShellActions, modifier: Modifier) {
    val p = pal()
    Box(modifier.fillMaxSize().background(p.bg), contentAlignment = Alignment.TopCenter) {
    Row(
        Modifier.widthIn(max = 1040.dp).fillMaxSize().padding(start = 32.dp, end = 32.dp, top = 40.dp),
        horizontalArrangement = Arrangement.spacedBy(48.dp),
    ) {
        Column(Modifier.width(200.dp)) {
            WText(settingsTitle(state), 16f, p.text, Modifier.padding(horizontal = 8.dp), weight = 600, tracking = -0.01f)
            Box(Modifier.height(20.dp))
            Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
                for (g in SettingsSection.groups(state.settings?.workspace == true, state.account.adminStats.admin)) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        WText(g, 11.5f, p.textMuted, Modifier.padding(start = 8.dp, bottom = 6.dp), weight = 600)
                        for (s in SettingsSection.entries.filter { it.group == g }) NavItem(s, s == section) { actions.openSettingsSection(s) }
                    }
                }
            }
        }
        if (noticesOpen(section, state)) {
            // The notices list scrolls by itself (a lazy list), so this column doesn't.
            Column(Modifier.weight(1f).widthIn(max = 680.dp).fillMaxHeight().padding(bottom = 24.dp)) {
                ThirdPartyNoticesScreen(actions)
            }
        } else {
            Column(Modifier.weight(1f).widthIn(max = 680.dp).fillMaxHeight().verticalScroll(rememberScrollState()).padding(bottom = 96.dp)) {
                if (!workspaceOpen(section, state)) SectionHead(section)
                SectionBody(section, state, actions)
            }
        }
    }
    }
}

@Composable
private fun NavItem(section: SettingsSection, active: Boolean, onClick: () -> Unit) {
    val p = pal()
    val color = if (active) p.accent else p.text2
    Row(
        Modifier.fillMaxWidth().height(32.dp)
            .background(if (active) p.bgActive else Color.Transparent, RoundedCornerShape(6.dp))
            .tappable(onClick).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        LIcon(section.icon, 16.dp, color)
        WText(section.title, 14f, color, weight = if (active) 500 else 400, lineHeight = 1.2f)
    }
}

@Composable
private fun SectionHead(section: SettingsSection) {
    val p = pal()
    val k = bodyScale()
    WText(section.title, 20f, p.text, weight = 700, tracking = -0.02f, lineHeight = 1.25f)
    section.description?.let { WText(it, 13f * k, p.textMuted, Modifier.padding(top = 4.dp), lineHeight = 1.45f, maxLines = 3) }
    Box(Modifier.height(24.dp))
}

@Composable
private fun SectionBody(section: SettingsSection, state: AppState, actions: ShellActions) {
    when (section) {
        SettingsSection.Profile -> ProfileSection(state, actions)
        SettingsSection.Workspaces -> com.notivelo.app.ui.workspace.SettingsWorkspacesSection(state, actions, LocalPhone.current)
        SettingsSection.Appearance -> AppearanceSection(state, actions)
        SettingsSection.Security -> SecuritySection(state, actions)
        SettingsSection.Notifications -> NotificationsSection(state, actions)
        SettingsSection.ConnectedApps -> ConnectedAppsSection(state, actions)
        SettingsSection.Shortcuts -> ShortcutsSection()
        SettingsSection.General -> com.notivelo.app.ui.workspace.WorkspaceGeneralSection(state, actions)
        SettingsSection.Teams -> com.notivelo.app.ui.workspace.TeamsSection(state, actions)
        SettingsSection.Tags -> com.notivelo.app.ui.workspace.TagsSection(state, actions)
        SettingsSection.Trash -> com.notivelo.app.ui.workspace.TrashSection(state, actions)
        SettingsSection.Activity -> com.notivelo.app.ui.workspace.ActivitySection(state, actions)
        SettingsSection.About -> AboutSection(state, actions)
        SettingsSection.AdminStats -> AdminStatsSection(state, actions)
    }
}

// Phone --------------------------------------------------------------------------------------------------------

@Composable
private fun PhoneSettings(state: AppState, section: SettingsSection?, actions: ShellActions, modifier: Modifier) {
    val p = pal()
    Column(modifier.fillMaxSize().background(p.bg)) {
        Box(Modifier.fillMaxWidth().hairline(p.border).statusBarsPadding()) {
            Row(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                // A workspace open in Settings > Workspaces goes back to the list of workspaces first.
                val back: () -> Unit = if (workspaceOpen(section, state)) ({ actions.unified.closeWorkspace() }) else ({ actions.settingsBack() })
                Box(Modifier.size(44.dp).tappable(back), contentAlignment = Alignment.Center) {
                    LIcon(Ic.chevronLeft, 22.dp, p.text2)
                }
                WText(settingsTitle(state), 15f, p.text, Modifier.weight(1f), weight = 600, align = androidx.compose.ui.text.style.TextAlign.Center)
                Box(Modifier.size(44.dp))
            }
        }
        if (noticesOpen(section, state)) {
            Column(Modifier.weight(1f).fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 16.dp)) {
                ThirdPartyNoticesScreen(actions)
            }
        } else Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 40.dp)) {
            if (section == null) {
                WText(settingsTitle(state), 24f, p.text, weight = 700, tracking = -0.02f, lineHeight = 1.25f)
                Box(Modifier.height(20.dp))
                Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
                    for (g in SettingsSection.groups(state.settings?.workspace == true, state.account.adminStats.admin)) SectionGroup(g) { actions.openSettingsSection(it) }
                }
            } else {
                if (!workspaceOpen(section, state)) SectionHead(section)
                SectionBody(section, state, actions)
            }
        }
    }
}

/** The list's group (`.settings.is-list .settings-nav-group`): heading, then 48 dp rows in a bordered card. */
@Composable
private fun SectionGroup(group: String, onPick: (SettingsSection) -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(12.dp)
    Column(Modifier.fillMaxWidth().background(p.bgElevated, shape).border(1.dp, p.border, shape).clip(shape)) {
        WText(group, 11.5f, p.textMuted, Modifier.padding(start = 16.dp, top = 12.dp, bottom = 4.dp), weight = 600)
        SettingsSection.entries.filter { it.group == group }.forEachIndexed { i, s ->
            Row(
                Modifier.fillMaxWidth().height(48.dp).tappable { onPick(s) }.padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                LIcon(s.icon, 16.dp, p.text2)
                WText(s.title, 15f, p.text, Modifier.weight(1f))
                LIcon(Ic.chevronRight, 16.dp, p.textMuted)
            }
            if (i < SettingsSection.entries.count { it.group == group } - 1) Box(Modifier.fillMaxWidth().height(1.dp).background(p.border))
        }
    }
}

/** Settings > Workspaces with one workspace open (it draws its own header and "‹ Workspaces" back). */
private fun workspaceOpen(section: SettingsSection?, state: AppState): Boolean =
    section == SettingsSection.Workspaces && state.unified.settingsWs != null

/** Settings > About with its Third-party notices open (they replace the section, with "‹ About" back). */
private fun noticesOpen(section: SettingsSection?, state: AppState): Boolean =
    section == SettingsSection.About && state.settings?.notices == true

/** "Settings", or "<workspace> settings" on the workspace's own page. */
internal fun settingsTitle(state: AppState): String =
    if (state.settings?.workspace == true) (state.workspace?.name ?: "Workspace") + " settings" else "Settings"
