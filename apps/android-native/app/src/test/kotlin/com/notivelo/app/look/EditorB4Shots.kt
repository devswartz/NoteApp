package com.notivelo.app.look

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.android.resources.Density
import com.notivelo.app.edit.GripDots
import com.notivelo.app.ui.page.BlockList
import com.notivelo.app.ui.page.OutlineRail
import com.notivelo.app.ui.page.PageEnv
import com.notivelo.app.ui.page.PageHeading
import com.notivelo.app.ui.page.PlacedBox
import com.notivelo.core.NodeKind
import org.junit.Rule
import org.junit.Test

/**
 * The b4 editor rows on their own: a highlighted code block (LOOK 1.6), a table with merged cells, the page outline's strip
 * and its open card (LOOK 4.5.4), the block grip (LOOK 4.5.5). Not reference states (no web reference shot shows them), so
 * collect-shots.py leaves them out of the pairs; compare by eye with LOOK.md.
 */
class EditorB4Shots {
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

    private val code = el(
        NodeKind.CodeBlock,
        listOf(a("language", "kotlin")),
        inl("// Totals per day\nfun total(xs: List<Int>): Int {\n    val n = 42\n    return xs.sum() + n // \"done\"\n}"),
    )

    private val merged = el(
        NodeKind.Table,
        children = listOf(
            el(NodeKind.TableRow, children = listOf(el(NodeKind.TableHeader, listOf(a("colspan", 2)), listOf(p("Q4 (merged)"))), el(NodeKind.TableHeader, children = listOf(p("Owner"))))),
            el(NodeKind.TableRow, children = listOf(el(NodeKind.TableCell, children = listOf(p("Plan"))), el(NodeKind.TableCell, children = listOf(p("Build"))), el(NodeKind.TableCell, listOf(a("rowspan", 2)), listOf(p("Sam (2 rows)"))))),
            el(NodeKind.TableRow, children = listOf(el(NodeKind.TableCell, children = listOf(p("Ship"))), el(NodeKind.TableCell, children = listOf(p("Review"))))),
        ),
    )

    private fun blocks(mode: ThemeMode) = shot(mode) {
        val env = PageEnv(pal(), false)
        Column {
            BlockList(listOf(code), env)
            Spacer(Modifier.height(24.dp))
            BlockList(listOf(merged), env)
        }
    }

    @Test fun code_highlight_and_merged_cells() = blocks(ThemeMode.Light)
    @Test fun dark_code_highlight_and_merged_cells() = blocks(ThemeMode.Dark)

    private val headings = listOf(
        PageHeading("a", 0, 1, "Plan"),
        PageHeading("a", 1, 2, "Goals"),
        PageHeading("a", 2, 2, "Risks"),
        PageHeading("b", 0, 3, "Open questions"),
    )
    private val placed = listOf(PlacedBox("a", 40f, 100f, 300f, 0.0), PlacedBox("b", 40f, 600f, 300f, 1.0))

    private fun outline(mode: ThemeMode, open: Boolean) = shot(mode) {
        Box(Modifier.fillMaxSize()) {
            OutlineRail(headings, placed, rememberScrollState(), PageEnv(pal(), false), Modifier.align(Alignment.TopEnd), startOpen = open)
        }
    }

    @Test fun outline_strip() = outline(ThemeMode.Light, false)
    @Test fun outline_card() = outline(ThemeMode.Light, true)
    @Test fun dark_outline_card() = outline(ThemeMode.Dark, true)

    @Test fun block_grip() = shot(ThemeMode.Light) {
        GripDots(pal().textMuted.copy(alpha = pal().textMuted.alpha * 0.6f), Modifier.size(20.dp, 24.dp))
    }
}
