package com.notivelo.app.ui.share

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.pages.PagesActions
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.SettingsField
import com.notivelo.app.ui.settings.SwitchToggle
import com.notivelo.app.ui.tappable

/** The page Share dialog: add people (members by name, anyone by email), what each may do, pending invites, the public link. */
@Composable
fun ShareDialog(pageId: String, title: String, state: AppState, pages: PagesActions) {
    val p = pal()
    val s = state.pages.share
    val share = pages.share
    LaunchedEffect(pageId) { share.load(pageId) }
    var query by rememberSaveable(pageId) { mutableStateOf("") }
    var canEdit by rememberSaveable(pageId) { mutableStateOf(true) }
    val me = state.user?.id
    val role = state.workspace?.role
    val roles = state.members.associate { it.id to it.role }
    val found = ShareRules.candidates(state.members, s.shares, me, query)
    val typedEmail = query.trim()
    val offerInvite = ShareRules.emailOk(typedEmail) && found.none { it.email.equals(typedEmail, ignoreCase = true) } &&
        s.shares.none { it.email.equals(typedEmail, ignoreCase = true) } && s.invites.none { it.email.equals(typedEmail, ignoreCase = true) }
    val busy = s.busy != null
    SettingsDialog(
        title = "Share \"$title\"",
        description = null,
        onClose = { pages.close() },
        footer = { SettingsButton("Done", { pages.close() }, kind = ButtonKind.Primary, modifier = Modifier.testTag("share-done")) },
    ) {
        Column(Modifier.heightIn(max = 460.dp).verticalScroll(rememberScrollState())) {
            SettingsField(
                "Add people", query, { query = it }, keyboardType = KeyboardType.Email, hint = "Name or email", enabled = !busy,
                modifier = Modifier.testTag("share-query"),
            )
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Chip("Can edit", canEdit, "perm-edit") { canEdit = true }
                Chip("Can view", !canEdit, "perm-view") { canEdit = false }
            }
            for (m in found) {
                PersonRow(m.name, m.email, m.color, Modifier.tappable { share.shareWithMember(pageId, m.id, canEdit); query = "" }.testTag("add-${m.id}")) {
                    WText("Share", 13f, p.accent, weight = 500)
                }
            }
            if (offerInvite) {
                val allowed = ShareRules.canInviteOutside(role)
                PersonRow(typedEmail, if (allowed) "Not in this workspace yet: invite by email" else "Only owners and admins can invite people from outside", null,
                    (if (allowed) Modifier.tappable { share.shareByEmail(pageId, typedEmail, canEdit); query = "" } else Modifier.alpha(0.5f)).testTag("invite-email")) {
                    if (allowed) WText("Invite", 13f, p.accent, weight = 500)
                }
            }
            if (s.message != null) WText(s.message, 13f, p.success, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 3, weight = 500)
            if (s.error != null) WText(s.error, 13f, p.danger, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 4)

            if (!s.loaded && !s.failed) WText("Loading…", 13f, p.textMuted, Modifier.padding(top = 14.dp))
            if (s.failed) {
                WText("Try again", 13f, p.accent, Modifier.padding(top = 14.dp).tappable { share.load(pageId) }, weight = 500)
            }
            if (s.loaded) {
                if (s.shares.isNotEmpty()) Heading("People with access")
                for (e in s.shares) {
                    val edit = ShareRules.effectiveEdit(e, roles[e.userId])
                    PersonRow(e.name, ShareRules.subline(e), e.color, Modifier.alpha(if (s.busy == e.userId) 0.5f else 1f).testTag("share-${e.userId}")) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            WText(
                                if (edit) "Can edit" else "Can view", 13f, p.text2,
                                Modifier.tappable { if (!busy) share.setEdit(pageId, e.userId, !e.canEdit) }.testTag("toggle-${e.userId}"),
                                weight = 500,
                            )
                            Box(Modifier.tappable { if (!busy) share.remove(pageId, e.userId) }.padding(4.dp).testTag("remove-${e.userId}")) { LIcon(Ic.x, 14.dp, p.textMuted) }
                        }
                    }
                }
                if (s.invites.isNotEmpty()) Heading("Invited")
                for (i in s.invites) {
                    PersonRow(i.email, if (i.canEdit) "Can edit once they join" else "Can view once they join", null, Modifier.alpha(if (s.busy == "invite:${i.email}") 0.5f else 1f).testTag("invite-${i.email}")) {
                        Box(Modifier.tappable { if (!busy) share.revokeInvite(pageId, i.email) }.padding(4.dp)) { LIcon(Ic.x, 14.dp, p.textMuted) }
                    }
                }
                Heading("Link")
                Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = 12.dp)) {
                        WText("Anyone with the link can view", 14f, p.text, weight = 500)
                        WText(ShareRules.linkNote(s.link != null), 12.5f, p.textMuted, Modifier.padding(top = 2.dp), lineHeight = 1.4f, maxLines = 3)
                    }
                    SwitchToggle(s.link != null, { share.setLink(pageId, it) }, Modifier.testTag("share-link-switch"), enabled = s.busy != "link")
                }
                if (s.link != null) LinkBox(s.link)
            }
        }
    }
}

@Composable
private fun Heading(text: String) {
    WText(text.uppercase(), 11.5f, pal().textMuted, Modifier.padding(top = 16.dp, bottom = 4.dp), weight = 600, tracking = 0.04f)
}

@Composable
private fun Chip(label: String, on: Boolean, tag: String, onClick: () -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Box(
        Modifier.background(if (on) p.bgActive else Color.Transparent, shape).border(1.dp, if (on) p.accent else p.border, shape)
            .tappable(onClick).padding(horizontal = 12.dp, vertical = 7.dp).testTag(tag),
    ) { WText(label, 13f, if (on) p.accent else p.text2, weight = 500, lineHeight = 1f) }
}

@Composable
private fun PersonRow(name: String, sub: String, color: String?, modifier: Modifier, trailing: @Composable () -> Unit) {
    val p = pal()
    Row(modifier.fillMaxWidth().padding(vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(28.dp).background(if (color != null) parseHex(color) else p.borderStrong, CircleShape), contentAlignment = Alignment.Center) {
            WText(name.trim().take(1).uppercase(), 12f, Color.White, weight = 600, lineHeight = 1f)
        }
        Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
            WText(name, 14f, p.text, weight = 500)
            WText(sub, 12.5f, p.textMuted)
        }
        trailing()
    }
}


@Composable
private fun LinkBox(url: String) {
    val p = pal()
    val clipboard = LocalClipboardManager.current
    var copied by rememberSaveable(url) { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier.fillMaxWidth().padding(top = 6.dp).background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(start = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        WText(url, 12.5f, p.text2, Modifier.weight(1f).testTag("share-link-url"))
        Box(Modifier.padding(6.dp)) {
            SettingsButton(if (copied) "Copied" else "Copy link", { clipboard.setText(AnnotatedString(url)); copied = true }, icon = Ic.copy, modifier = Modifier.testTag("share-copy"))
        }
    }
}
