package com.notivelo.app.ui.settings

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.pal

/** The app's version name (the web sends its own), "dev" when the package can't be read. */
internal fun appVersion(context: Context): String = try {
    context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "dev"
} catch (e: Exception) {
    "dev"
}

/** "Send feedback" (`FeedbackDialog.tsx`): a message up to 4000 characters, sent with the app version and where you are. Open while the account state says so. */
@Composable
fun FeedbackHost(state: AppState, actions: ShellActions) {
    val f = state.account.feedback
    if (!f.open) return
    val p = pal()
    val k = bodyScale()
    val context = LocalContext.current
    val version = remember { appVersion(context) }
    val tooLong = f.draft.length > FeedbackRules.MAX
    val shape = RoundedCornerShape(8.dp)
    SettingsDialog(
        title = "Send feedback",
        description = null,
        onClose = actions.account::closeFeedback,
        footer = {
            SettingsButton("Cancel", actions.account::closeFeedback, enabled = !f.busy)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton(if (f.busy) "Sending…" else "Send", { actions.account.sendFeedback(version) }, kind = ButtonKind.Primary, enabled = FeedbackRules.canSend(f.draft) && !f.busy)
        },
    ) {
        WText("What's on your mind?", 13f * k, p.text, weight = 500, lineHeight = 1.3f)
        Box(Modifier.padding(top = 6.dp))
        BasicTextField(
            value = f.draft,
            onValueChange = actions.account::setFeedbackDraft,
            enabled = !f.busy,
            textStyle = WebType.style(if (LocalPhone.current) 16f else 14f, 400, 1.4f).copy(color = p.text),
            cursorBrush = SolidColor(p.text),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth().height(140.dp).background(p.bg, shape).border(1.dp, if (tooLong) p.danger else p.border, shape),
            decorationBox = { inner ->
                Box(Modifier.fillMaxSize().padding(10.dp), contentAlignment = Alignment.TopStart) {
                    if (f.draft.isEmpty()) WText("A bug, an idea, something confusing…", 14f * k, p.textPlaceholder, maxLines = 2)
                    inner()
                }
            },
        )
        WText("${f.draft.length} / ${FeedbackRules.MAX}", 12f * k, if (tooLong) p.danger else p.textMuted, Modifier.padding(top = 6.dp), lineHeight = 1.3f)
        WText(
            "This goes to the Notivelo team along with your name and email, the page you are on, and your app version and device type. We may reply by email.",
            12f * k, p.textMuted, Modifier.padding(top = 10.dp), lineHeight = 1.4f, maxLines = 6,
        )
    }
}
