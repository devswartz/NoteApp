package com.notivelo.app.ui.workspace

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.WsLooks
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.look.parseHex
import com.notivelo.app.ui.WorkspaceIconTile
import com.notivelo.app.ui.settings.bodyScale
import com.notivelo.app.ui.tappable

/** What the workspace icon picker says (the web's `WorkspaceIconPicker` and the General card around it). */
internal object WorkspaceIconText {
    const val TITLE = "Icon"
    const val HELP = "Shown wherever this workspace is named, so it never looks like a notebook."
    const val NOT_ALLOWED = "Only owners and admins can change it."
    const val EMOJI = "Emoji…"
    const val EMOJI_PLACEHOLDER = "Type or paste an emoji"
    const val EMOJI_ERROR = "One emoji, please"
    const val NO_COLOR = "No colour"

    fun help(canChange: Boolean) = if (canChange) HELP else NOT_ALLOWED
}

/**
 * The workspace icon picker (the web's `WorkspaceIconPicker`): the preset icons and "Emoji…" (one typed emoji), then
 * "No colour" and the colours. Every pick goes to [onChange] at once with the icon and the colour to save.
 * [emojiIcon] turns typed text into the stored `emoji:<emoji>`, or none when it is not one emoji.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun WorkspaceIconPicker(
    icon: String?,
    color: String?,
    enabled: Boolean,
    emojiIcon: (String) -> String?,
    modifier: Modifier = Modifier,
    onChange: (icon: String?, color: String?) -> Unit,
) {
    val p = pal()
    val emoji = WsLooks.emoji(icon)
    val preset = if (emoji == null) WsLooks.preset(icon) else null
    var emojiOpen by remember { mutableStateOf(emoji != null) }
    var typed by remember { mutableStateOf(emoji ?: "") }
    Column(modifier.alpha(if (enabled) 1f else 0.6f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            for ((id, label) in WsLooks.PRESETS) {
                IconOption(label, preset == id && !emojiOpen, enabled, Modifier.testTag("ws-icon-$id"), {
                    emojiOpen = false
                    onChange(id, color)
                }) { WorkspaceIconTile(id, color, 28.dp) }
            }
            IconOption(WorkspaceIconText.EMOJI, emojiOpen || emoji != null, enabled, Modifier.testTag("ws-icon-emoji"), { emojiOpen = true }) {
                if (emoji != null) {
                    WorkspaceIconTile(icon, color, 28.dp)
                } else {
                    val line = p.borderStrong
                    Box(
                        Modifier.size(28.dp).drawBehind {
                            val dash = 3.dp.toPx()
                            drawRoundRect(line, cornerRadius = CornerRadius(8.dp.toPx()), style = Stroke(1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, dash))))
                        },
                        contentAlignment = Alignment.Center,
                    ) { LIcon(Ic.faceSlightlySmilingPlus, 17.dp, p.text2) }
                }
            }
        }
        if (emojiOpen) {
            val bad = typed.isNotBlank() && emojiIcon(typed) == null
            EmojiField(typed, enabled, bad) { t ->
                typed = t.take(32)
                emojiIcon(typed)?.let { onChange(it, color) }
            }
            if (bad) WText(WorkspaceIconText.EMOJI_ERROR, 12f * bodyScale(), p.danger, lineHeight = 1.3f)
        }
        FlowRow(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            ColorOption(null, WorkspaceIconText.NO_COLOR, WsLooks.color(color) == null, enabled) { onChange(icon, null) }
            for (c in WsLooks.COLORS) {
                ColorOption(c, c, c.equals(color, ignoreCase = true), enabled) { onChange(icon, c) }
            }
        }
    }
}

/** One icon to pick: a 46 dp square (the web's touch size), the chosen one with an accent border on the soft accent. */
@Composable
private fun IconOption(label: String, on: Boolean, enabled: Boolean, modifier: Modifier, onPick: () -> Unit, content: @Composable () -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier
            .size(46.dp)
            .background(if (on) p.accentSoft else Color.Transparent, shape)
            .border(1.dp, if (on) p.accent else Color.Transparent, shape)
            .then(if (enabled) Modifier.tappable(onPick) else Modifier)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { content() }
}

/** One colour to pick (30 dp, the web's touch size): [hex] none is "No colour"; the chosen one has a tick and an accent ring. */
@Composable
private fun ColorOption(hex: String?, label: String, on: Boolean, enabled: Boolean, onPick: () -> Unit) {
    val p = pal()
    Box(
        Modifier
            .size(36.dp)
            .then(if (on) Modifier.border(2.dp, p.accent, CircleShape) else Modifier)
            .then(if (enabled) Modifier.tappable(onPick) else Modifier)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(30.dp)
                .background(if (hex == null) p.bgHover else parseHex(hex), CircleShape)
                .border(1.dp, if (hex == null) p.border else Color.Black.copy(alpha = 0.12f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (on) LIcon(Ic.check, 12.dp, if (hex == null) p.text2 else Color.White)
        }
    }
}

/** The emoji input: one line, at most 220 dp wide, with the placeholder while empty. */
@Composable
private fun EmojiField(value: String, enabled: Boolean, bad: Boolean, onChange: (String) -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    BasicTextField(
        value = value,
        onValueChange = onChange,
        enabled = enabled,
        singleLine = true,
        textStyle = WebType.style(18f, 400, 1.3f).copy(color = if (enabled) p.text else p.textMuted),
        cursorBrush = SolidColor(p.text),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
        modifier = Modifier
            .widthIn(max = 220.dp)
            .height(40.dp)
            .background(p.bg, shape)
            .border(1.dp, if (bad) p.danger else p.border, shape)
            .testTag("ws-icon-emoji-input"),
        decorationBox = { inner ->
            Box(Modifier.fillMaxSize().padding(horizontal = 10.dp), contentAlignment = Alignment.CenterStart) {
                if (value.isEmpty()) WText(WorkspaceIconText.EMOJI_PLACEHOLDER, 14f, p.textMuted)
                inner()
            }
        },
    )
}
