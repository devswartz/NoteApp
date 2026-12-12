package com.notivelo.app.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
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
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable

/** Text sizes written in `em` on the web follow the body: 14 on a tablet, 15 on a phone. */
@Composable
internal fun bodyScale(): Float = if (LocalPhone.current) 15f / 14f else 1f

/** The web's `.card`: elevated, 1 dp border, radius 12, padding 20, 16 below. [danger] tints the border. */
@Composable
internal fun SettingsCard(
    modifier: Modifier = Modifier,
    title: String? = null,
    description: String? = null,
    danger: Boolean = false,
    content: @Composable () -> Unit,
) {
    val p = pal()
    val k = bodyScale()
    val shape = RoundedCornerShape(12.dp)
    val border = if (danger) lerpColor(p.border, p.danger, 0.4f) else p.border
    Column(
        modifier.fillMaxWidth().padding(bottom = 16.dp).background(p.bgElevated, shape).border(1.dp, border, shape).padding(20.dp),
    ) {
        if (title != null) WText(title, 15f, p.text, weight = 600, lineHeight = 1.3f, maxLines = 2)
        if (description != null) {
            WText(description, 13f * k, p.textMuted, Modifier.padding(top = 4.dp), lineHeight = 1.45f, maxLines = 6)
        }
        if (title != null || description != null) Box(Modifier.height(14.dp))
        content()
    }
}

private fun lerpColor(a: Color, b: Color, t: Float) = Color(
    a.red + (b.red - a.red) * t, a.green + (b.green - a.green) * t, a.blue + (b.blue - a.blue) * t, 1f,
)

/** A card's footer (`.card-footer`): a rule across the card, then the buttons at the right. */
@Composable
internal fun CardFooter(content: @Composable () -> Unit) {
    val p = pal()
    Column(Modifier.fillMaxWidth()) {
        Box(Modifier.height(20.dp))
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.border))
        Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
            content()
        }
    }
}

enum class ButtonKind { Primary, Secondary, Danger }

/** The web's `.btn`: 32 high (40 on a phone), radius 8, 14/500. */
@Composable
internal fun SettingsButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: ButtonKind = ButtonKind.Secondary,
    enabled: Boolean = true,
    icon: Int? = null,
) {
    val p = pal()
    val phone = LocalPhone.current
    val shape = RoundedCornerShape(8.dp)
    val bg = when (kind) {
        ButtonKind.Primary -> p.accentSolid
        ButtonKind.Danger -> p.danger
        ButtonKind.Secondary -> p.bgElevated
    }
    val fg = when (kind) {
        ButtonKind.Primary -> p.textOnAccent
        ButtonKind.Danger -> Color.White
        ButtonKind.Secondary -> p.text
    }
    Row(
        modifier
            .height(if (phone) 40.dp else 32.dp)
            .alpha(if (enabled) 1f else 0.5f)
            .background(bg, shape)
            .then(if (kind == ButtonKind.Secondary) Modifier.border(1.dp, p.border, shape) else Modifier)
            .then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
    ) {
        if (icon != null) LIcon(icon, 15.dp, fg)
        WText(label, 14f * bodyScale(), fg, weight = 500, lineHeight = 1f)
    }
}

/** A labelled text input (`.input`): 40 high on a phone, 34 on a tablet; the focused one has the accent ring. */
@Composable
internal fun SettingsField(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    secret: Boolean = false,
    enabled: Boolean = true,
    hint: String? = null,
    error: String? = null,
    keyboardType: KeyboardType = KeyboardType.Text,
    ime: ImeAction = ImeAction.Next,
    onDone: () -> Unit = {},
) {
    val p = pal()
    val phone = LocalPhone.current
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    val ringed = focused && enabled
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        WText(label, 13f * bodyScale(), p.text, weight = 500, lineHeight = 1.3f)
        BasicTextField(
            value = value,
            onValueChange = onChange,
            enabled = enabled,
            singleLine = true,
            textStyle = WebType.style(if (phone) 16f else 14f, 400, 1.3f).copy(color = if (enabled) p.text else p.textMuted),
            cursorBrush = SolidColor(p.text),
            visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else keyboardType, imeAction = ime),
            keyboardActions = KeyboardActions(onDone = { onDone() }, onGo = { onDone() }),
            modifier = Modifier
                .fillMaxWidth()
                .height(if (phone) 40.dp else 34.dp)
                .onFocusChanged { focused = it.isFocused }
                .drawBehind {
                    if (ringed) {
                        val inflate = 1.5.dp.toPx()
                        drawRoundRect(
                            p.accentSoft, Offset(-inflate, -inflate), Size(size.width + 2 * inflate, size.height + 2 * inflate),
                            CornerRadius(8.dp.toPx() + inflate), style = Stroke(width = 3.dp.toPx()),
                        )
                    }
                }
                .background(if (enabled) p.bg else p.bgSubtle, shape)
                .border(1.dp, if (error != null) p.danger else if (ringed) p.accent else p.border, shape),
            decorationBox = { inner -> Box(Modifier.fillMaxSize().padding(horizontal = 10.dp), contentAlignment = Alignment.CenterStart) { inner() } },
        )
        if (error != null) WText(error, 12f * bodyScale(), p.danger, lineHeight = 1.3f, maxLines = 3)
        else if (hint != null) WText(hint, 12f * bodyScale(), p.textMuted, lineHeight = 1.3f, maxLines = 2)
    }
}

/** The avatar colour swatches (`.swatch`: 20 dp, 32 on a phone; the chosen one has a 2 dp ring 2 dp off). */
@Composable
internal fun ColorSwatches(colors: List<String>, selected: String, onPick: (String) -> Unit) {
    val p = pal()
    val phone = LocalPhone.current
    val size = if (phone) 32.dp else 20.dp
    val gap = if (phone) 12.dp else 10.dp
    @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(gap - 8.dp)) {
        for (c in colors) {
            val on = c.equals(selected, ignoreCase = true)
            Box(
                Modifier.size(size + 8.dp).then(if (on) Modifier.border(2.dp, p.text, CircleShape) else Modifier).tappable { onPick(c) },
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.size(size).background(parseHex(c), CircleShape))
            }
        }
    }
}
