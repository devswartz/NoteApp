package com.notivelo.app.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.testTag
import com.notivelo.app.data.NotebookOpen
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.stringResource
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.Palette
import com.notivelo.app.look.PagePalettes
import com.notivelo.app.look.Palettes
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable

private val THEME_OPTIONS = listOf<Triple<String, String, Int?>>(
    Triple("light", "Light", Ic.sun),
    Triple("dark", "Dark", Ic.moon),
    Triple("hybrid", "Hybrid", Ic.contrast),
    Triple("system", "System", Ic.monitor),
)

/** Appearance (`AppearanceSettings.tsx`): theme, accent colour (both kept on this device) and the three theme previews. */
@Composable
internal fun AppearanceSection(state: AppState, actions: ShellActions) {
    val account = state.account
    SettingsCard {
        SettingRow("Theme", "“Hybrid” keeps the app dark and the page light. “System” follows your device’s light or dark setting.") {
            Segmented(THEME_OPTIONS, account.theme, actions.account::setTheme)
        }
        RowGap()
        SettingRow("Accent colour", "Buttons, links, selection and the highlighted item in lists.") {
            AccentPicker(account.accent, actions.account::setAccent)
        }
        RowGap()
        ThemePreviews(account.theme, account.accent, actions.account::setTheme)
    }
    // Tablets only: a phone always shows a notebook's sections, and has no pages panel.
    if (!LocalPhone.current) {
        SettingsCard {
            SettingRow("When opening a notebook", "What a notebook shows when you pick it. Kept on this device.") {
                NotebookOpenPicker(state.notebookOpen, actions::setNotebookOpen)
            }
            // The separate pages panel next to the sections, from 1200 dp wide (AppearanceSettings.tsx); kept on this device.
            val ui = com.notivelo.app.ui.palette.LocalShellUi.current
            RowGap()
            SettingRow(stringResource(R.string.appearance_pagesPanel), stringResource(R.string.appearance_pagesPanelDetail)) {
                SwitchToggle(ui.pagesPanel, ui::changePagesPanel, Modifier.testTag("pages-panel"))
            }
        }
    }
}

/** "Last page I had open" (default), "Notebook overview", "First page": a select (`.input` with a chevron) opening the app's menu. */
@Composable
private fun NotebookOpenPicker(value: NotebookOpen, onPick: (NotebookOpen) -> Unit) {
    val p = pal()
    var open by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    Box {
        Row(
            Modifier.height(if (LocalPhone.current) 44.dp else 32.dp).background(p.bg, shape).border(1.dp, p.border, shape)
                .tappable { open = true }.testTag("notebook-open").padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            WText(value.label, 14f * bodyScale(), p.text, lineHeight = 1f)
            LIcon(Ic.chevronDown, 14.dp, p.text2)
        }
        Menu(open, { open = false }) {
            for (m in NotebookOpen.entries) {
                MenuRow(m.label, m == value, icon = if (m == value) Ic.check else null) {
                    open = false
                    onPick(m)
                }
            }
        }
    }
}

/** The accent swatches (`.accent-picker`): 32 dp cells (44 on a phone) with a 26 dp dot; the chosen one has a tick and a 2 dp ring 2 dp off. */
@Composable
internal fun AccentPicker(selected: String, onPick: (String) -> Unit) {
    val p = pal()
    val cell = if (LocalPhone.current) 44.dp else 32.dp
    @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(if (LocalPhone.current) 0.dp else 6.dp)) {
        for (a in Accents.all) {
            val on = a.id == selected
            Box(Modifier.size(cell).tappable { onPick(a.id) }, contentAlignment = Alignment.Center) {
                Box(
                    Modifier
                        .then(if (on) Modifier.border(2.dp, a.swatch, CircleShape).padding(2.dp) else Modifier)
                        .size(if (on) 34.dp else 26.dp)
                        .background(a.swatch, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    if (on) LIcon(Ic.check, 14.dp, androidx.compose.ui.graphics.Color.White)
                }
            }
        }
    }
}

/** Light, Dark and Hybrid in miniature with the current accent; the tile of the theme in use has a 2 dp accent outline. */
@Composable
private fun ThemePreviews(theme: String, accent: String, onPick: (String) -> Unit) {
    val p = pal()
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(if (LocalPhone.current) 8.dp else 12.dp)) {
        for ((id, label) in listOf("light" to "Light", "dark" to "Dark", "hybrid" to "Hybrid")) {
            val chrome = Accents.apply(if (id == "light") Palettes.light else Palettes.dark, accent)
            val page = Accents.apply(if (id == "dark") Palettes.dark else if (id == "hybrid") PagePalettes.hybrid() else Palettes.light, accent)
            val on = theme == id
            Column(Modifier.weight(1f).tappable { onPick(id) }, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.fillMaxWidth().padding(2.dp).then(if (on) Modifier.border(2.dp, p.accent, RoundedCornerShape(10.dp)).padding(2.dp) else Modifier)) {
                    PreviewWindow(chrome, page, hybrid = id == "hybrid")
                }
                WText(label, 13f * bodyScale(), if (on) p.text else p.text2, weight = if (on) 600 else 400, lineHeight = 1.3f)
            }
        }
    }
}

/** `.tp-window`: a ribbon strip, a sidebar with three rows and a page with a title, two lines, a link and a button. */
@Composable
private fun PreviewWindow(chrome: Palette, page: Palette, hybrid: Boolean) {
    val shape = RoundedCornerShape(8.dp)
    Column(
        Modifier.fillMaxWidth().aspectRatio(16f / 10f).clip(shape).background(chrome.bg, shape).border(1.dp, chrome.borderStrong, shape),
    ) {
        Row(
            Modifier.fillMaxWidth().weight(0.16f).background(chrome.bgSubtle).padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Box(Modifier.width(22.dp).height(4.dp).background(chrome.borderStrong, RoundedCornerShape(2.dp)))
            Box(Modifier.width(12.dp).height(4.dp).background(chrome.borderStrong, RoundedCornerShape(2.dp)))
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(chrome.border))
        Row(Modifier.fillMaxWidth().weight(0.84f)) {
            Column(
                Modifier.fillMaxHeight().weight(0.3f).background(chrome.bgSidebar).padding(horizontal = 5.dp, vertical = 7.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Box(Modifier.fillMaxWidth().height(6.dp).background(chrome.bgActive, RoundedCornerShape(2.dp)))
                Box(Modifier.fillMaxWidth().height(6.dp).background(chrome.border, RoundedCornerShape(2.dp)))
                Box(Modifier.fillMaxWidth().height(6.dp).background(chrome.border, RoundedCornerShape(2.dp)))
            }
            Box(Modifier.fillMaxHeight().width(1.dp).background(chrome.border))
            Box(Modifier.fillMaxHeight().weight(0.7f).background(chrome.bg)) {
                val pageModifier = if (hybrid) Modifier.fillMaxSize().padding(start = 3.dp, end = 3.dp, top = 3.dp).clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp)) else Modifier.fillMaxSize()
                Column(pageModifier.background(page.bg).padding(horizontal = 7.dp, vertical = 7.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Box(Modifier.fillMaxWidth(0.55f).height(6.dp).background(page.text, RoundedCornerShape(2.dp)))
                    Box(Modifier.fillMaxWidth(0.85f).height(3.dp).background(page.textMuted.copy(alpha = 0.6f), RoundedCornerShape(2.dp)))
                    Box(Modifier.fillMaxWidth(0.6f).height(3.dp).background(page.textMuted.copy(alpha = 0.6f), RoundedCornerShape(2.dp)))
                    Box(Modifier.fillMaxWidth(0.35f).height(3.dp).background(page.accent, RoundedCornerShape(2.dp)))
                    Box(Modifier.fillMaxWidth(0.3f).height(9.dp).background(page.accentSolid, RoundedCornerShape(3.dp)))
                }
            }
        }
    }
}
