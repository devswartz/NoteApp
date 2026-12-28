package com.notivelo.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal

/**
 * After "Create account" at the core: which account is signed in, with Sign out (the web's `SignedInAsNotice`). A core that already had a session in
 * the browser continues as that account without showing its sign-up page, so the person must see whose account this is. Looks like [UpdateToast] and
 * stays until one of the two is used.
 */
@Composable
fun SignedInAsToast(email: String, onSignOut: () -> Unit, onClose: () -> Unit, modifier: Modifier = Modifier) {
    val p = pal()
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgInverse, shape)
            .padding(start = 16.dp, end = 6.dp, top = 4.dp, bottom = 4.dp)
            .testTag("signed-in-as-toast"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        WText(stringResource(R.string.login_signedInAs, email), 13.5f, p.textInverse, Modifier.weight(1f, fill = false), lineHeight = 1.3f, maxLines = 1)
        WText(stringResource(R.string.login_signedInAs_signOut), 13.5f, p.accent, Modifier.tappable(onSignOut).padding(horizontal = 8.dp, vertical = 10.dp).testTag("signed-in-as-sign-out"), weight = 600, lineHeight = 1.3f)
        Box(Modifier.size(36.dp).tappable(onClose).testTag("signed-in-as-close"), contentAlignment = Alignment.Center) {
            LIcon(Ic.x, 16.dp, p.textInverse)
        }
    }
}
