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
 * Resend (a minute apart), "I've verified, continue" (re-reads the account), and Sign out for a wrong address.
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
        Text(
            buildAnnotatedString {
                append("We sent a confirmation link to ")
                withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = p.text)) { append(email) }
                append(". Open it to start using Notivelo. The link works once, for 24 hours.")
            },
            style = base,
        )
        state.info?.let { WText(it, 12.5f * k, p.textMuted, Modifier.padding(top = 14.dp), lineHeight = 1.4f, maxLines = 4) }
        state.error?.let {
            WText(
                it, 13f * k, p.danger,
                Modifier.padding(top = 14.dp).fillMaxWidth().background(p.danger.copy(alpha = 0.1f), RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 8.dp),
                lineHeight = 1.4f, maxLines = 4,
            )
        }
        Column(Modifier.padding(top = 20.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            AuthButton(if (state.checking) "Checking…" else "I've verified, continue", primary = true, enabled = !state.checking, onClick = actions::recheckVerified)
            AuthButton(resendLabel(state.cooldown), primary = false, enabled = !state.sending && state.cooldown == 0, onClick = actions::resendVerification)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
            WText("Wrong address? ", 12.5f * k, p.textMuted)
            WText("Sign out", 12.5f * k, p.accent, Modifier.tappable(onSignOut), weight = 500)
        }
    }
}
