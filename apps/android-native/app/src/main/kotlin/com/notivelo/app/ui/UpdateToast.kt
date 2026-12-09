package com.notivelo.app.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.UpdateOffer
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal

/**
 * The sticky "A new version is available" toast (the web's `AppUpdates`, Apple's `sticky`): Update opens the page that has it (the Play listing),
 * the close button remembers the version so it is not offered again until a newer one comes out. It stays until one of the two is used.
 */
@Composable
fun UpdateToast(offer: UpdateOffer?, onOpen: (UpdateOffer) -> Unit, onClose: () -> Unit, modifier: Modifier = Modifier) {
    if (offer == null) return
    val p = pal()
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgInverse, shape)
            .padding(start = 16.dp, end = 6.dp, top = 4.dp, bottom = 4.dp)
            .testTag("update-toast"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        WText("A new version is available", 13.5f, p.textInverse, lineHeight = 1.3f, maxLines = 1)
        WText("Update", 13.5f, p.accent, Modifier.tappable { onOpen(offer) }.padding(horizontal = 8.dp, vertical = 10.dp).testTag("update-open"), weight = 600, lineHeight = 1.3f)
        androidx.compose.foundation.layout.Box(Modifier.size(36.dp).tappable(onClose).testTag("update-close"), contentAlignment = Alignment.Center) {
            LIcon(Ic.x, 16.dp, p.textInverse)
        }
    }
}

/** Opens the offer's page in the browser or the Play Store app. */
@Composable
fun UpdateToastHost(offer: UpdateOffer?, onClose: () -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    UpdateToast(offer, { o ->
        try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(o.url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { }
    }, onClose, modifier)
}
