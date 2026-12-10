package com.notivelo.app.ui.auth

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import com.notivelo.app.R
import com.notivelo.app.ui.Field
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.AuthButton
import com.notivelo.app.ui.AuthFrame
import com.notivelo.app.ui.tappable

/** The label of the Resend button (the web's, with its countdown). */
fun resendLabel(cooldown: Int): String = if (cooldown > 0) "Resend email (${cooldown}s)" else "Resend email"

/**
 * "Check your email" (`CheckEmail.tsx`): shown instead of the app to a signed-in user whose address is not confirmed.
 * The 6-digit code from the email (Confirm), Resend (a minute apart), "I've verified, continue" (re-reads the account), and Sign out
 * for a wrong address. Opened from the emailed invite link, InviteController confirms with its proof instead ("joining").
 */
@Composable
fun CheckEmailScreen(
    email: String,
    state: AuthState,
    actions: AuthActions,
    onSignOut: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = pal()
    val phone = LocalPhone.current
    val k = if (phone) 15f / 14f else 1f
    AuthFrame(modifier) {
        WText(
            "Check your email", 22f, p.text, Modifier.padding(top = if (phone) 23.dp else 20.dp, bottom = 17.dp),
            weight = 700, lineHeight = 1.3f, tracking = -0.02f,
        )
        val base = WebType.style(14f * k, 400, 1.5f).copy(color = p.textMuted)
        val sent = stringResource(R.string.checkEmail_sent, email, "Notivelo")
        Text(
            buildAnnotatedString {
                // The address in bold, wherever the translation puts it.
                val at = if (email.isEmpty()) -1 else sent.indexOf(email)
                if (at < 0) append(sent) else {
                    append(sent.substring(0, at))
                    withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = p.text)) { append(email) }
                    append(sent.substring(at + email.length))
                }
            },
            style = base,
        )
        Column(Modifier.padding(top = 18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Field(
                stringResource(R.string.checkEmail_codeLabel), state.code, actions::setCode, k, phone,
                KeyboardType.NumberPassword, ImeAction.Go, onGo = actions::confirmCode,
            )
            AuthButton(
                stringResource(if (state.confirming) R.string.checkEmail_confirming else R.string.checkEmail_confirm),
                primary = true, enabled = !state.confirming && state.code.length == 6, onClick = actions::confirmCode,
            )
        }
        if (state.joining) WText(stringResource(R.string.checkEmail_joining), 12.5f * k, p.textMuted, Modifier.padding(top = 14.dp), lineHeight = 1.4f, maxLines = 4)
        state.info?.let { WText(it, 12.5f * k, p.textMuted, Modifier.padding(top = 14.dp), lineHeight = 1.4f, maxLines = 4) }
        state.error?.let {
            WText(
                it, 13f * k, p.danger,
                Modifier.padding(top = 14.dp).fillMaxWidth().background(p.danger.copy(alpha = 0.1f), RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 8.dp),
                lineHeight = 1.4f, maxLines = 4,
            )
        }
        Column(Modifier.padding(top = 20.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            AuthButton(if (state.checking) "Checking…" else "I've verified, continue", primary = false, enabled = !state.checking, onClick = actions::recheckVerified)
            AuthButton(resendLabel(state.cooldown), primary = false, enabled = !state.sending && state.cooldown == 0, onClick = actions::resendVerification)
        }
        WText(stringResource(R.string.checkEmail_codeHint), 12.5f * k, p.textMuted, Modifier.fillMaxWidth().padding(bottom = 6.dp), align = TextAlign.Center, lineHeight = 1.4f, maxLines = 3)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
            WText("Wrong address? ", 12.5f * k, p.textMuted)
            WText("Sign out", 12.5f * k, p.accent, Modifier.tappable(onSignOut), weight = 500)
        }
    }
}
