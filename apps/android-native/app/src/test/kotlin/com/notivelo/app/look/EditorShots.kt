package com.notivelo.app.look

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.android.resources.Density
import com.notivelo.app.edit.LinkEditorCard
import com.notivelo.app.edit.LinkPrefill
import org.junit.Rule
import org.junit.Test

/**
 * The editor's popups and ribbon groups on their own (b3 editor rows): the link editor, the ribbon's formatting groups. Not
 * reference states (the web's are inside a page), so collect-shots.py leaves them out of the pairs; compare them by eye with
 * docs/rewrite/look/reference (`ribbon-page-active.png`, the link editor in LOOK.md 4.9).
 */
class EditorShots {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5.copy(screenWidth = 780, screenHeight = 360, xdpi = 320, ydpi = 320, density = Density.XHIGH, softButtons = false),
        theme = "android:Theme.Material.Light.NoActionBar",
    )

    private fun shot(mode: ThemeMode, content: @Composable () -> Unit) = paparazzi.snapshot {
        NotiveloTheme(mode) {
            Box(Modifier.fillMaxSize().background(pal().bg).padding(16.dp)) { content() }
        }
    }

    private fun link(mode: ThemeMode, pre: LinkPrefill, phone: Boolean = true) = shot(mode) {
        LinkEditorCard(pre, 358f, phone, pal(), { _, _ -> }, {}, {}, {}, autoFocus = false)
    }

    @Test fun link_editor_new() = link(ThemeMode.Light, LinkPrefill(0, 8, "the docs", "", false))
    @Test fun link_editor_existing() = link(ThemeMode.Light, LinkPrefill(0, 8, "the docs", "https://example.com/docs", true))
    @Test fun dark_link_editor_existing() = link(ThemeMode.Dark, LinkPrefill(0, 8, "the docs", "https://example.com/docs", true))
    @Test fun link_editor_empty_tablet() = link(ThemeMode.Light, LinkPrefill(0, 0, "", "", false), phone = false)
}
