package com.notivelo.app.ui.share

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.initialsColor
import com.notivelo.app.look.initialsOf
import com.notivelo.app.look.pal
import com.notivelo.app.look.parseHex
import com.notivelo.app.ui.calendar.Segmented
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.bodyScale
import com.notivelo.core.AccessRequest
import com.notivelo.core.accessRequestAskDescription
import com.notivelo.core.accessRequestAskedLine
import com.notivelo.core.accessRequestGiveLabel
import com.notivelo.core.accessRequestOutcome
import com.notivelo.core.accessRequestPendingNote
import com.notivelo.core.accessRequestRoleHelp
import com.notivelo.core.accessRequestWho
import java.time.Instant

// "Request access" to a notebook, as the web has it (RequestAccess.tsx, AccessRequestPage.tsx): the button under a page that can't be
// shown, its ask dialog, and the request a notification opens (Approve / Decline for someone who manages the notebook).

/**
 * A page that can't be shown: [text], and under it "Request access" (once the server says it knows access requests), or the
 * "Access requested" note with "Withdraw" after asking.
 */
@Composable
fun NoAccessMessage(state: AppState, actions: ShellActions, pageId: String, text: String, p: Palette) {
    val access = state.account.access
    LaunchedEffect(Unit) { actions.account.checkAccessRequests() }
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            WText(text, 14f, p.textMuted, lineHeight = 1.5f, maxLines = 3, align = TextAlign.Center)
            val sent = access.sent[pageId]
            if (sent != null) {
                WText(accessRequestPendingNote(sent.notebookName), 12.5f, p.textMuted, Modifier.padding(top = 12.dp).widthIn(max = 360.dp), lineHeight = 1.4f, maxLines = 4, align = TextAlign.Center)
                SettingsButton(stringResource(R.string.accessRequest_withdraw), { actions.account.withdrawAccessRequest(sent.id) }, Modifier.padding(top = 8.dp), enabled = !access.withdrawing)
            } else if (access.supported) {
                SettingsButton(stringResource(R.string.accessRequest_request), { actions.account.openRequestAccess(pageId) }, Modifier.padding(top = 12.dp), kind = ButtonKind.Primary, icon = Ic.keyRound)
            }
        }
    }
}

/** The two dialogs, open while the account state says so. */
@Composable
fun AccessRequestHost(state: AppState, actions: ShellActions) {
    val access = state.account.access
    access.ask?.let { AskDialog(it, actions) }
    access.shown?.let { RequestDialog(it, access.withdrawing, actions) }
}

@Composable
private fun AskDialog(a: AskAccessState, actions: ShellActions) {
    val p = pal()
    val k = bodyScale()
    val shape = RoundedCornerShape(8.dp)
    SettingsDialog(
        title = stringResource(R.string.accessRequest_request),
        description = accessRequestAskDescription(null, true),
        onClose = actions.account::closeRequestAccess,
        footer = {
            SettingsButton(stringResource(R.string.common_cancel), actions.account::closeRequestAccess, enabled = !a.busy)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton(if (a.busy) stringResource(R.string.accessRequest_sending) else stringResource(R.string.accessRequest_send), actions.account::sendRequestAccess, kind = ButtonKind.Primary, enabled = !a.busy)
        },
    ) {
        WText(stringResource(R.string.accessRequest_askTo), 12.5f * k, p.textMuted)
        Box(Modifier.padding(top = 6.dp))
        Segmented(AccessRequestRules.ASK_ROLES, a.role, actions.account::setRequestAccessRole)
        WText(stringResource(R.string.accessRequest_message), 12.5f * k, p.textMuted, Modifier.padding(top = 12.dp))
        Box(Modifier.padding(top = 6.dp))
        BasicTextField(
            value = a.message,
            onValueChange = actions.account::setRequestAccessMessage,
            enabled = !a.busy,
            textStyle = WebType.style(if (LocalPhone.current) 16f else 14f, 400, 1.4f).copy(color = p.text),
            cursorBrush = SolidColor(p.text),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth().height(84.dp).background(p.bg, shape).border(1.dp, p.border, shape),
            decorationBox = { inner ->
                Box(Modifier.fillMaxSize().padding(10.dp), contentAlignment = Alignment.TopStart) {
                    if (a.message.isEmpty()) WText(stringResource(R.string.accessRequest_messageHint), 14f * k, p.textPlaceholder)
                    inner()
                }
            },
        )
        a.error?.let { WText(it, 12.5f * k, p.danger, Modifier.padding(top = 10.dp), lineHeight = 1.4f, maxLines = 4) }
    }
}

@Composable
private fun RequestDialog(v: AccessRequestView, withdrawing: Boolean, actions: ShellActions) {
    val r = v.request
    val close = actions.account::closeAccessRequest
    if (r == null) {
        val loading = !v.missing && v.error == null
        SettingsDialog(
            title = if (v.missing) stringResource(R.string.accessRequest_notFound) else stringResource(R.string.accessRequest_title),
            description = when {
                v.missing -> stringResource(R.string.accessRequest_notFoundText)
                loading -> stringResource(R.string.accessRequest_loading)
                else -> v.error
            },
            onClose = close,
            footer = { SettingsButton(stringResource(R.string.common_close), close) },
        ) {}
        return
    }
    val p = pal()
    val k = bodyScale()
    val now = remember(r) { Instant.now() }
    val what = AccessRequestRules.actions(r)
    val busy = v.busy || withdrawing
    SettingsDialog(
        title = r.notebookName,
        description = stringResource(R.string.accessRequest_titleIn, r.workspaceName),
        onClose = close,
        footer = {
            when (what) {
                AccessRequestRules.Actions.Decide -> {
                    SettingsButton(stringResource(R.string.accessRequest_decline), { actions.account.decideAccessRequest(false) }, enabled = !busy)
                    Box(Modifier.padding(start = 8.dp))
                    SettingsButton(stringResource(R.string.accessRequest_approve), { actions.account.decideAccessRequest(true) }, kind = ButtonKind.Primary, enabled = !busy)
                }
                AccessRequestRules.Actions.Withdraw -> {
                    SettingsButton(stringResource(R.string.accessRequest_withdrawRequest), { actions.account.withdrawAccessRequest(r.id) }, enabled = !busy)
                    Box(Modifier.padding(start = 8.dp))
                    SettingsButton(stringResource(R.string.common_close), close, kind = ButtonKind.Primary)
                }
                AccessRequestRules.Actions.None -> SettingsButton(stringResource(R.string.common_close), close)
            }
        },
    ) {
        Row(verticalAlignment = Alignment.Top) {
            Requester(r)
            Column(Modifier.padding(start = 10.dp)) {
                WText(accessRequestWho(r), 14f * k, p.text, lineHeight = 1.4f, maxLines = 3)
                WText(accessRequestAskedLine(r, relativeTime(r.createdAt, now)), 12.5f * k, p.textMuted, Modifier.padding(top = 2.dp), lineHeight = 1.4f, maxLines = 2)
            }
        }
        if (r.message.isNotEmpty()) {
            val bar = p.border
            WText(
                r.message, 14f * k, p.text2,
                Modifier.padding(top = 12.dp).drawBehind { drawRect(bar, Offset.Zero, Size(3.dp.toPx(), size.height)) }.padding(start = 12.dp, top = 4.dp, bottom = 4.dp),
                lineHeight = 1.5f, maxLines = 12,
            )
        }
        if (what == AccessRequestRules.Actions.Decide) {
            WText(accessRequestGiveLabel(r), 12.5f * k, p.textMuted, Modifier.padding(top = 12.dp))
            Box(Modifier.padding(top = 6.dp))
            Segmented(AccessRequestRules.DECIDE_ROLES, v.role, actions.account::setAccessRequestRole)
            WText(accessRequestRoleHelp(AccessRequestRules.decideRole(v.role)), 12.5f * k, p.textMuted, Modifier.padding(top = 6.dp), lineHeight = 1.4f, maxLines = 3)
        } else {
            WText(accessRequestOutcome(r, r.decidedAt?.let { relativeTime(it, now) } ?: ""), 14f * k, p.text, Modifier.padding(top = 12.dp), lineHeight = 1.5f, maxLines = 4)
        }
    }
}

/** The requester's initials on the web's grey (AccessRequestPage.tsx: `#8a8f98`). */
@Composable
private fun Requester(r: AccessRequest) {
    val color = parseHex("#8a8f98")
    Box(Modifier.size(30.dp).background(color, CircleShape), contentAlignment = Alignment.Center) {
        WText(initialsOf(r.requesterName), 30f * 0.42f, initialsColor(color), weight = 600, lineHeight = 1f, tracking = -0.02f)
    }
}
