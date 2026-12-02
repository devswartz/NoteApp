package com.notivelo.app.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AVATAR_COLORS
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.profileChanges
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.Avatar

/** Profile: name, email (read only), avatar colour with Save changes; then the sign-out card. */
@Composable
internal fun ProfileSection(state: AppState, actions: ShellActions) {
    val user = state.user ?: return
    val p = pal()
    val k = bodyScale()
    val phone = LocalPhone.current
    var name by rememberSaveable(user.name) { mutableStateOf(user.name) }
    var color by rememberSaveable(user.color) { mutableStateOf(user.color) }
    val saving = state.settings?.saving == true
    val dirty = profileChanges(user, name, color) != null
    val preview = user.copy(name = name.ifBlank { user.name }, color = color)
    SettingsCard {
        val fields: @Composable () -> Unit = {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                SettingsField("Name", name, { name = it }, ime = androidx.compose.ui.text.input.ImeAction.Done, onDone = { if (dirty && !saving) actions.saveProfile(name, color) })
                SettingsField("Email", user.email, {}, enabled = false, hint = "Your sign-in email can’t be changed yet.")
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    WText("Avatar colour", 13f * k, p.text2, weight = 500, lineHeight = 1.3f)
                    ColorSwatches(AVATAR_COLORS, color) { color = it }
                }
            }
        }
        if (phone) {
            Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
                Avatar(preview, 56.dp)
                fields()
            }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                Avatar(preview, 56.dp)
                Column(Modifier.weight(1f)) { fields() }
            }
        }
        CardFooter {
            SettingsButton("Save changes", { actions.saveProfile(name, color) }, kind = ButtonKind.Primary, enabled = dirty && !saving)
        }
    }
    SettingsCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                WText("Sign out", 14f * k, p.text, weight = 600, lineHeight = 1.3f)
                WText("Sign out of Notivelo on this device.", 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 2)
            }
            SettingsButton("Sign out", actions::signOut, icon = Ic.logOut)
        }
    }
    AccountCards(state, actions)
}

/** About: the app and the platform. */
@Composable
internal fun AboutSection(state: AppState) {
    val p = pal()
    val k = bodyScale()
    SettingsCard {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            WText("Notivelo", 14f * k, p.text, weight = 600, lineHeight = 1.3f)
            WText("Collaborative notes with built-in task management", 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 2)
        }
        androidx.compose.foundation.layout.Box(Modifier.size(16.dp))
        AboutRow("Platform", "Android")
    }
}

@Composable
internal fun AboutRow(label: String, value: String) {
    val p = pal()
    val k = bodyScale()
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        WText(label, 13f * k, p.textMuted, Modifier.width(140.dp))
        WText(value, 13f * k, p.text, maxLines = 2)
    }
}
