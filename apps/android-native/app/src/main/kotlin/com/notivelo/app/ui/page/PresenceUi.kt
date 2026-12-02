package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import com.notivelo.app.data.PagePerson
import com.notivelo.app.data.Presence
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.initialsColor
import com.notivelo.app.look.initialsOf
import com.notivelo.app.ui.tappable

/** A person's avatar: their colour, initials in white or black (whichever contrasts). */
@Composable
private fun PersonAvatar(name: String, color: String, size: Int, ring: androidx.compose.ui.graphics.Color?, modifier: Modifier = Modifier) {
    val c = parseHex(color)
    Box(
        modifier.size(size.dp).then(if (ring != null) Modifier.border(2.dp, ring, CircleShape) else Modifier).padding(if (ring != null) 2.dp else 0.dp).background(c, CircleShape),
        contentAlignment = Alignment.Center,
    ) { WText(initialsOf(name), size * 0.42f, initialsColor(c), weight = 600, lineHeight = 1f, tracking = -0.02f) }
}

/**
 * The page bar's "who's here" (collabPresence.tsx `PresenceStack`, Apple's `PresenceStack`): overlapping avatars (up to [max], the
 * last one "+N") that open the list "On this page now" with each person's state.
 */
@Composable
fun PresenceStack(people: List<PagePerson>, max: Int, p: Palette, modifier: Modifier = Modifier, following: PagePerson? = null, onFollow: (PagePerson) -> Unit = {}) {
    if (people.isEmpty()) return
    var open by remember { mutableStateOf(false) }
    val (shown, extra) = Presence.shown(people, max)
    Box(modifier) {
        Row(
            Modifier.testTag("page-presence").semantics { contentDescription = Presence.label(people) }
                .height(32.dp).tappable { open = !open }.padding(horizontal = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            for ((i, u) in shown.withIndex()) PersonAvatar(u.name, u.color, 24, p.bg, Modifier.offset(x = (-6 * i).dp))
            Box(
                Modifier.offset(x = (-6 * shown.size).dp).size(24.dp).border(2.dp, p.bg, CircleShape).padding(2.dp).background(p.bgSubtle, CircleShape),
                contentAlignment = Alignment.Center,
            ) { WText(if (extra > 0) "+$extra" else "${people.size}", 10f, p.text2, weight = 600, lineHeight = 1f) }
        }
        if (open) {
            val dy = with(androidx.compose.ui.platform.LocalDensity.current) { 36.dp.roundToPx() }
            Popup(alignment = Alignment.TopEnd, offset = IntOffset(0, dy), onDismissRequest = { open = false }, properties = PopupProperties(focusable = true)) {
                PresenceMenu(people, p) { u -> FollowButton(following?.id == u.id, p) { onFollow(u); open = false } }
            }
        }
    }
}

/** "On this page now": who, and whether they are editing or viewing. */
@Composable
fun PresenceMenu(people: List<PagePerson>, p: Palette, extra: @Composable (PagePerson) -> Unit = {}) {
    val shape = RoundedCornerShape(10.dp)
    Column(
        Modifier.width(330.dp).testTag("presence-menu")
            .shadow(12.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape).border(1.dp, p.border, shape).padding(4.dp),
    ) {
        WText("On this page now", 11.5f, p.textMuted, Modifier.padding(horizontal = 10.dp, vertical = 6.dp), weight = 600)
        for (u in people) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 32.dp).padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                PersonAvatar(u.name, u.color, 22, null)
                WText(u.name, 14f, p.text, Modifier.weight(1f), lineHeight = 1.3f)
                WText(Presence.role(u), 12f, p.textMuted, lineHeight = 1.3f)
                extra(u)
            }
        }
    }
}
