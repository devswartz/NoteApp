package com.notivelo.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.WsLook
import com.notivelo.app.data.WsLooks
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.pal
import com.notivelo.app.look.parseHex

/** Workspace id → its icon and colour ([com.notivelo.app.data.AppState.workspaceLooks]), so a workspace's icon can be drawn wherever it is named. */
val LocalWorkspaceLooks = compositionLocalOf<Map<String, WsLook>> { emptyMap() }

/** The drawable of a preset workspace icon (the web's `WORKSPACE_ICON_PRESETS`). */
internal fun workspaceGlyph(preset: String): Int = when (preset) {
    "home" -> Ic.houseS21
    "briefcase" -> Ic.briefcaseS21
    "church" -> Ic.churchS21
    "school" -> Ic.schoolS21
    "team" -> Ic.usersS21
    "heart" -> Ic.heartS21
    "star" -> Ic.starS21
    else -> Ic.folderS21
}

/** The icon of the workspace [workspaceId] (the folder on the neutral tile when it has none), [size] wide and high. */
@Composable
fun WorkspaceIcon(workspaceId: String?, size: Dp, modifier: Modifier = Modifier) {
    val look = workspaceId?.let { LocalWorkspaceLooks.current[it] }
    WorkspaceIconTile(look?.icon, look?.color, size, modifier)
}

/**
 * A workspace's icon tile (the web's `WorkspaceIcon`): corners 28% of the edge. Without a colour the tile is the hover
 * background with a border and a secondary-text glyph; with one, the colour at 16% over the background (18% behind an emoji),
 * a border of the colour at 30% and the glyph in the colour. The glyph is 62% of the tile, an emoji 66%.
 */
@Composable
fun WorkspaceIconTile(icon: String?, color: String?, size: Dp, modifier: Modifier = Modifier) {
    val p = pal()
    val tint = WsLooks.color(color)?.let { parseHex(it) }
    val emoji = WsLooks.emoji(icon)
    val shape = RoundedCornerShape(size * 0.28f)
    val bg = if (tint == null) p.bgHover else tint.copy(alpha = if (emoji != null) 0.18f else 0.16f).compositeOver(p.bg)
    Box(
        modifier.size(size).background(bg, shape).border(1.dp, tint?.copy(alpha = 0.3f) ?: p.border, shape),
        contentAlignment = Alignment.Center,
    ) {
        if (emoji != null) {
            val font = with(LocalDensity.current) { (size * 0.66f).toSp() }
            BasicText(emoji, style = TextStyle(fontSize = font, color = p.text), maxLines = 1, softWrap = false)
        } else {
            LIcon(workspaceGlyph(WsLooks.preset(icon)), size * 0.62f, tint ?: p.text2)
        }
    }
}
