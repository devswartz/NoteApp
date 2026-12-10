package com.notivelo.app.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable

/**
 * The web's `.setting-row`: a title with a small muted line on the left and a control on the right; on a phone the control wraps under the text.
 * [control] is drawn at the right (tablet) or below (phone).
 */
@Composable
internal fun SettingRow(title: String, description: String?, modifier: Modifier = Modifier, control: @Composable () -> Unit) {
    val p = pal()
    val k = bodyScale()
    val text: @Composable (Modifier) -> Unit = { m ->
        Column(m, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            WText(title, 14f * k, p.text, weight = 500, lineHeight = 1.3f, maxLines = 2)
            if (description != null) WText(description, 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 6)
        }
    }
    if (LocalPhone.current) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            text(Modifier.fillMaxWidth())
            control()
        }
    } else {
        Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            text(Modifier.weight(1f))
            control()
        }
    }
}

/** The gap between two rows of one card (`.card > .setting-row + .setting-row`, space-5). */
@Composable
internal fun RowGap() {
    Box(Modifier.height(20.dp))
}

/** The web's `.segmented`: a hover-coloured track, 2 dp padding; the chosen segment is elevated. 26 dp high (36 on a phone). */
@Composable
internal fun <T> Segmented(options: List<Triple<T, String, Int?>>, value: T, onChange: (T) -> Unit, modifier: Modifier = Modifier) {
    val p = pal()
    val phone = LocalPhone.current
    Row(modifier.background(p.bgHover, RoundedCornerShape(8.dp)).padding(2.dp)) {
        for ((v, label, icon) in options) {
            val on = v == value
            val shape = RoundedCornerShape(6.dp)
            Row(
                Modifier
                    .height(if (phone) 36.dp else 26.dp)
                    .then(if (on) Modifier.shadow(1.dp, shape, clip = false, ambientColor = p.shadow, spotColor = p.shadow).background(p.bgElevated, shape) else Modifier)
                    .tappable { onChange(v) }
                    .semantics { role = Role.RadioButton }
                    .padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (icon != null) LIcon(icon, 15.dp, if (on) p.text else p.text2)
                WText(label, 13f, if (on) p.text else p.text2, weight = 500, lineHeight = 1f)
            }
        }
    }
}

/** The web's `.switch`: 40 x 24, a white knob; on is the solid accent. */
@Composable
internal fun SwitchToggle(checked: Boolean, onChange: (Boolean) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val p = pal()
    Box(
        modifier
            .alpha(if (enabled) 1f else 0.5f)
            .size(width = 40.dp, height = 24.dp)
            .background(if (checked) p.accentSolid else p.borderStrong, CircleShape)
            .then(if (enabled) Modifier.tappable { onChange(!checked) } else Modifier)
            .semantics {
                role = Role.Switch
                toggleableState = if (checked) ToggleableState.On else ToggleableState.Off
            },
    ) {
        Box(
            Modifier
                .padding(start = if (checked) 18.dp else 2.dp, top = 2.dp)
                .size(20.dp)
                .shadow(1.dp, CircleShape, clip = false, ambientColor = p.shadow, spotColor = p.shadow)
                .background(Color.White, CircleShape),
        )
    }
}
