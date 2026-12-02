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
import androidx.compose.foundation.layout.Row
import androidx.compose.ui.Alignment
import com.notivelo.app.edit.LinkEditorCard
import com.notivelo.app.edit.NoteEditGroups
import com.notivelo.app.edit.NoteEditGroupsWith
import com.notivelo.app.edit.TableMenuCard
import com.notivelo.app.edit.CodeLanguageMenu
import com.notivelo.core.CodeLanguage
import com.notivelo.core.TableState
import com.notivelo.app.ui.tablet.RibbonMetrics
import com.notivelo.core.ViewActive
import com.notivelo.core.ViewMark
import com.notivelo.core.ViewMarkKind
import com.notivelo.app.edit.LinkPrefill
import com.notivelo.app.data.NoActions
import com.notivelo.app.ui.page.BoxMenu
import com.notivelo.app.ui.page.BoxMenuCard
import com.notivelo.app.ui.page.BoxSelection
import com.notivelo.app.ui.page.CanvasMenuCard
import com.notivelo.app.ui.page.IconPickerCard
import com.notivelo.app.ui.page.TemplatePicker
import com.notivelo.app.ui.page.PageColorMenu
import com.notivelo.app.ui.page.RuleLinesMenu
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
        deviceConfig = DeviceConfig.PIXEL_5.copy(screenWidth = 780, screenHeight = 1000, xdpi = 320, ydpi = 320, density = Density.XHIGH, softButtons = false),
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
    @Test fun table_menu() = shot(ThemeMode.Light) { TableMenuCard(TableState(true, false, true), pal()) {} }
    @Test fun code_language_menu() = shot(ThemeMode.Light) {
        CodeLanguageMenu("python", listOf(CodeLanguage("", "Auto-detect"), CodeLanguage("python", "Python"), CodeLanguage("rust", "Rust")), pal(), 220.dp) {}
    }
    @Test fun box_menu() = shot(ThemeMode.Light) {
        val sel = BoxSelection().also { it.longPressBox("a", 0, 0) }
        BoxMenuCard(sel, NoActions, pal(), phone = false)
    }
    @Test fun dark_box_menu_phone() = shot(ThemeMode.Dark) {
        val sel = BoxSelection().also { it.longPressBox("a", 0, 0) }
        BoxMenuCard(sel, NoActions, pal(), phone = true)
    }
    @Test fun canvas_menu() = shot(ThemeMode.Light) {
        val sel = BoxSelection()
        CanvasMenuCard(BoxMenu.OnCanvas(0.0, 0.0, 0, 0), sel, NoActions, pal())
    }
    @Test fun icon_picker() = shot(ThemeMode.Light) { IconPickerCard(true, pal(), true) {} }
    @Test fun dark_icon_picker() = shot(ThemeMode.Dark) { IconPickerCard(false, pal(), true) {} }
    @Test fun template_picker() = shot(ThemeMode.Light) { TemplatePicker("w", "s", emptyList(), pal(), NoActions) }
    @Test fun dark_template_picker() = shot(ThemeMode.Dark) { TemplatePicker("w", "s", emptyList(), pal(), NoActions) }
    @Test fun page_colour_menu() = shot(ThemeMode.Light) { PageColorMenu("blue", pal()) {} }
    @Test fun rule_lines_menu() = shot(ThemeMode.Light) { RuleLinesMenu("lines", pal()) {} }
    @Test fun link_editor_empty_tablet() = link(ThemeMode.Light, LinkPrefill(0, 0, "", "", false), phone = false)
}

/** The note ribbon's Text, Lists and Insert groups on a 1180 x 60 strip at 1x (ribbon-page-idle.png / ribbon-page-active.png). */
class EditorRibbonShots {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5.copy(screenWidth = 1180, screenHeight = 60, xdpi = 160, ydpi = 160, density = Density.MEDIUM, softButtons = false),
        theme = "android:Theme.Material.Light.NoActionBar",
    )

    private fun ribbon(mode: ThemeMode, editing: Boolean, active: ViewActive?, widthDp: Int) = paparazzi.snapshot {
        NotiveloTheme(mode) {
        Row(
            Modifier.background(pal().bgSidebar).padding(start = 6.dp, top = 5.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            NoteEditGroups(RibbonMetrics(widthDp.dp), editing, active) {}
        }
        }
    }

    private val boldH2 = ViewActive(listOf(ViewMark(ViewMarkKind.BOLD, null), ViewMark(ViewMarkKind.TEXT_COLOR, "red")), "heading", 2.toUByte(), "bulletList", false, false)

    @Test fun ribbon_edit_idle() = ribbon(ThemeMode.Light, false, null, 820)
    @Test fun ribbon_edit_active() = ribbon(ThemeMode.Light, true, boldH2, 820)
    @Test fun dark_ribbon_edit_active() = ribbon(ThemeMode.Dark, true, boldH2, 820)
    @Test fun ribbon_edit_active_wide() = ribbon(ThemeMode.Light, true, boldH2, 1180)

    private fun ribbonIn(table: TableState?, code: String?, widthDp: Int) = paparazzi.snapshot {
        NotiveloTheme(ThemeMode.Light) {
            Row(Modifier.background(pal().bgSidebar).padding(start = 6.dp, top = 5.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                val a = ViewActive(emptyList(), if (code != null) "codeBlock" else "paragraph", 0.toUByte(), null, false, code != null)
                NoteEditGroupsWith(RibbonMetrics(widthDp.dp), true, a, table, code, listOf(CodeLanguage("", "Auto-detect"), CodeLanguage("python", "Python")), {})
            }
        }
    }

    @Test fun ribbon_table_wide() = ribbonIn(TableState(true, true, false), null, 1180)
    @Test fun ribbon_table_small() = ribbonIn(TableState(false, false, true), null, 820)
    @Test fun ribbon_code_language() = ribbonIn(null, "python", 1180)
}
