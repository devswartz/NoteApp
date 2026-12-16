package com.notivelo.app.ui.workspace

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.initialsColor
import com.notivelo.app.look.initialsOf
import com.notivelo.app.look.pal
import com.notivelo.app.look.parseHex
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsCard
import com.notivelo.app.ui.settings.bodyScale
import com.notivelo.app.ui.tappable
import java.time.LocalDate

/** Workspace settings > Activity (`ActivityFeed.tsx`): who changed what, grouped by day; a page or task entry opens it. */
@Composable
fun ActivitySection(state: AppState, actions: ShellActions) {
    val feed = state.account.activity
    val p = pal()
    val k = bodyScale()
    LaunchedEffect(state.workspaceId) { actions.account.loadActivity() }
    val mine = feed.workspaceId == state.workspaceId
    if (!mine || !feed.loaded) {
        SettingsCard {
            WText(if (mine && feed.failed) "Could not load the activity." else "Loading…", 14f * k, p.textMuted)
            if (mine && feed.failed) {
                Box(Modifier.padding(top = 12.dp))
                SettingsButton("Try again", actions.account::loadActivity)
            }
        }
        return
    }
    if (feed.entries.isEmpty()) {
        SettingsCard { WText("Nothing yet. Changes to pages, tasks and members will show up here.", 14f * k, p.textMuted, lineHeight = 1.45f, maxLines = 3) }
        return
    }
    val pageIds = remember(state.tree) { state.tree?.pages?.map { it.id }?.toSet().orEmpty() }
    val days = remember(feed.entries) { ActivityRules.byDay(feed.entries, LocalDate.now()) }
    Column(Modifier.fillMaxWidth()) {
        for ((day, entries) in days) {
            WText(day.uppercase(), 12f, p.textMuted, Modifier.padding(top = 12.dp, bottom = 6.dp), weight = 600, tracking = 0.04f, lineHeight = 1.3f)
            for (e in entries) {
                val actor = state.members.firstOrNull { it.id == e.actorId }
                val name = actor?.name ?: "Former member"
                val clickable = ActivityRules.clickable(e, pageIds)
                Row(
                    Modifier.fillMaxWidth().then(
                        if (clickable) Modifier.tappable {
                            if (e.targetType == "page") actions.openPage(e.targetId) else {
                                actions.closeSettings()
                                actions.openTask(e.targetId)
                            }
                        } else Modifier,
                    ).padding(vertical = 8.dp, horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    val color = parseHex(actor?.color ?: "#999999")
                    Box(Modifier.size(26.dp).background(color, CircleShape), contentAlignment = Alignment.Center) {
                        WText(initialsOf(name), 10.9f, initialsColor(color), weight = 600, lineHeight = 1f)
                    }
                    androidx.compose.material3.Text(
                        buildAnnotatedString {
                            pushStyle(SpanStyle(fontWeight = FontWeight.SemiBold))
                            append(name)
                            pop()
                            append(" " + e.summary)
                        },
                        modifier = Modifier.weight(1f),
                        color = p.text,
                        style = WebType.style(14f * k, 400, 1.35f),
                    )
                    WText(ActivityRules.time(e.createdAt), 12f * k, p.textMuted)
                }
            }
        }
        if (feed.more) {
            Box(Modifier.padding(top = 12.dp))
            SettingsButton(if (feed.loadingMore) "Loading…" else "Load older", actions.account::loadOlderActivity, enabled = !feed.loadingMore)
        }
    }
}
