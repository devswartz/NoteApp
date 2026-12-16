package com.notivelo.app.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.notifications.CatchUpRules
import com.notivelo.app.ui.notifications.FollowItems
import com.notivelo.app.ui.pages.MenuSurface
import com.notivelo.core.CatchUpSettingsChange
import com.notivelo.core.FollowEntry

/**
 * Settings → Notifications → Catch up (the web's CatchUpRows): Catch up on/off, the return summary, the two push switches and
 * each followed notebook's level. Only when the server has Catch up (`catchUpSettings().supported`): today's server shows nothing new.
 */
@Composable
internal fun CatchUpSettingsCard(state: AppState, actions: ShellActions) {
    LaunchedEffect(Unit) { actions.account.loadCatchUpSettings() }
    val cu = state.account.inbox.catchUp
    val s = cu.settings ?: return
    if (!s.supported) return
    val p = pal()
    var picking by remember { mutableStateOf<FollowEntry?>(null) }
    SettingsCard(title = CatchUpRules.TITLE, modifier = Modifier.testTag("settings-catchup")) {
        SettingRow("Catch up", "Collect others’ changes in notebooks you share, in the bell’s Catch up tab") {
            SwitchToggle(s.catchUp, { actions.account.saveCatchUpSettings(CatchUpSettingsChange(catchUp = it)) }, Modifier.testTag("catchup-on"))
        }
        RowGap()
        SettingRow("Show a summary when I come back", "After 8 hours away: “2 mentions · 14 changes in 3 notebooks”") {
            SwitchToggle(s.catchUp && s.toast, { actions.account.saveCatchUpSettings(CatchUpSettingsChange(toast = it)) }, enabled = s.catchUp)
        }
        RowGap()
        SettingRow("Notify me about @mentions", "A push when someone mentions you. The bell always shows it") {
            SwitchToggle(s.pushMentions, { actions.account.saveCatchUpSettings(CatchUpSettingsChange(pushMentions = it)) })
        }
        RowGap()
        SettingRow("Notify me for notebooks set to All activity", "Pushes for edits in notebooks you follow with All activity") {
            SwitchToggle(s.pushFollowed, { actions.account.saveCatchUpSettings(CatchUpSettingsChange(pushFollowed = it)) })
        }
        val items = cu.follow?.takeIf { it.supported }?.items.orEmpty()
        if (s.catchUp && items.isNotEmpty()) {
            RowGap()
            SettingRow("Followed notebooks", "How much each shared notebook tells you") {}
            Column(Modifier.fillMaxWidth().padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for (f in items) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        WText(f.name, 14f * bodyScale(), p.text, Modifier.weight(1f))
                        SettingsButton(CatchUpRules.levelLabel(f.level), { picking = f }, icon = Ic.chevronDown, modifier = Modifier.testTag("follow-level-${f.id}"))
                    }
                }
            }
        }
    }
    picking?.let { f ->
        val level = cu.follow?.items?.firstOrNull { it.id == f.id }?.level ?: f.level
        MenuSurface(f.name, onClose = { picking = null }) {
            FollowItems(level, onPick = {
                actions.account.setFollowLevel(f.id, it)
                picking = null
            }, onCatchUpHere = null)
        }
    }
}
