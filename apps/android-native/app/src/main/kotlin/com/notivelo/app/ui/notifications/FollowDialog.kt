package com.notivelo.app.ui.notifications

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.TABLET_MIN_WIDTH
import com.notivelo.app.ui.pages.MenuDivider
import com.notivelo.app.ui.pages.MenuSurface
import com.notivelo.app.ui.tappable
import com.notivelo.core.FollowLevel

/** Notebook menu → Follow (the web's FollowMenu.tsx): All activity / Catch-up only / Muted, then "Catch up on this notebook". */
@Composable
fun FollowHost(state: AppState, actions: ShellActions) {
    val cu = state.account.inbox.catchUp
    val id = cu.followFor ?: return
    val entry = cu.follow?.items?.firstOrNull { it.id == id }
    val name = entry?.name ?: state.tree?.notebooks?.firstOrNull { it.id == id }?.name
    MenuSurface(if (name != null) "Follow · $name" else "Follow", onClose = { actions.account.openFollow(null) }) {
        FollowItems(entry?.level ?: FollowLevel.CATCH_UP, onPick = { actions.account.setFollowLevel(id, it) }) {
            actions.account.openFollow(null)
            actions.account.openCatchUp(id)
        }
    }
}

/** The dialog's rows (the look shots draw them in a menu card). */
@Composable
internal fun FollowItems(level: FollowLevel, onPick: (FollowLevel) -> Unit, onCatchUpHere: (() -> Unit)?) {
    val p = pal()
    val phone = LocalConfiguration.current.screenWidthDp < TABLET_MIN_WIDTH
    Column(Modifier.testTag("follow-menu")) {
        for (l in CatchUpRules.levels) {
            val on = l == level
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = if (phone) 52.dp else 44.dp)
                    .tappable { onPick(l) }
                    .padding(horizontal = 10.dp, vertical = 6.dp)
                    .testTag("follow-" + l.name.lowercase()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    Modifier.size(16.dp).border(if (on) 5.dp else 1.5.dp, if (on) p.accent else p.borderStrong, CircleShape),
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    WText(CatchUpRules.levelLabel(l), if (phone) 15f else 14f, p.text)
                    WText(CatchUpRules.levelNote(l), 12f, p.textMuted, maxLines = 2)
                }
            }
        }
        if (onCatchUpHere == null) return@Column
        MenuDivider()
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = if (phone) 44.dp else 32.dp)
                .tappable(onCatchUpHere)
                .padding(horizontal = 10.dp)
                .testTag("follow-catch-up-here"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            LIcon(Ic.clock, 15.dp, p.textMuted)
            WText("Catch up on this notebook", if (phone) 15f else 14f, p.text)
        }
    }
}
