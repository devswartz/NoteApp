package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.edit.EdRibbonButton
import com.notivelo.app.edit.RibbonPopup
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.PagePalettes
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tablet.RibbonMetrics
import com.notivelo.app.ui.tappable

/** One rule lines choice: the value, the words, the icon (none for None). */
class RuleChoice(val value: String, val label: String, val icon: Int?)

/** The ribbon's Page group menus (Toolbar.tsx `PageColorMenu` / `RuleLinesMenu`; LOOK.md 4.1 Page). Pure, for the tests. */
object PageSettingsRules {
    /** The page colours in the menu's order (the core's PAGE_COLORS); "none" is "No colour". */
    val colors = listOf("none", "yellow", "green", "blue", "purple", "pink", "grey")

    val rules: List<RuleChoice> = listOf(RuleChoice("none", "None", null), RuleChoice("lines", "Lines", Ic.rows3), RuleChoice("grid", "Grid", Ic.grid3x3))

    /** What a pick writes: nothing when it is what the page has (or not a known value). */
    fun colorChange(current: String, pick: String): String? = pick.takeIf { it != current && it in colors }

    fun rulesChange(current: String, pick: String): String? = pick.takeIf { it != current && rules.any { r -> r.value == it } }
}

/** "Page colour": the label and a 4-column grid of 32 x 32 swatches (radius 7, 1 dp `--border-strong`, the selected one a 2 dp accent ring; No colour struck). */
@Composable
fun PageColorMenu(current: String, p: Palette, onPick: (String) -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    Column(
        Modifier
            .shadow(12.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .padding(4.dp)
            .testTag("page-colour-menu"),
    ) {
        WText("Page colour", 12f, p.textMuted, Modifier.padding(start = 4.dp, end = 4.dp, top = 2.dp, bottom = 6.dp), weight = 500)
        for (row in PageSettingsRules.colors.chunked(4)) {
            Row(Modifier.padding(bottom = 4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for (c in row) {
                    val tile = RoundedCornerShape(7.dp)
                    val on = c == current
                    Box(
                        Modifier
                            .size(32.dp)
                            .background(if (c == "none") p.bg else PagePalettes.tinted(p, c).bg, tile)
                            .border(if (on) 2.dp else 1.dp, if (on) p.accent else p.borderStrong, tile)
                            .tappable { onPick(c) }
                            .testTag("page-colour-$c"),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (c == "none") Box(Modifier.size(width = 18.dp, height = 2.dp).rotate(-35f).background(p.textMuted))
                    }
                }
            }
        }
    }
}

/** Rule lines: None, Lines (Rows3), Grid (Grid3x3); the current one has the check. */
@Composable
fun RuleLinesMenu(current: String, p: Palette, onPick: (String) -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    Column(
        Modifier
            .width(170.dp)
            .shadow(12.dp, shape, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .padding(4.dp)
            .testTag("rule-lines-menu"),
    ) {
        for (r in PageSettingsRules.rules) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(32.dp)
                    .background(if (r.value == current) p.bgHover else Color.Transparent, RoundedCornerShape(6.dp))
                    .tappable { onPick(r.value) }
                    .padding(horizontal = 10.dp)
                    .testTag("rule-lines-${r.value}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(Modifier.width(18.dp), contentAlignment = Alignment.Center) { if (r.icon != null) LIcon(r.icon, 15.dp, p.textMuted) }
                WText(r.label, 14f, p.text, Modifier.weight(1f))
                if (r.value == current) LIcon(Ic.check, 14.dp, p.accent)
            }
        }
    }
}

/** Page colour (PaintBucket with a 3 dp bar in the page tint) and Rule lines, each with its menu. [onSet] writes (colour, rules), null leaving one alone. */
@Composable
fun PageSettingsButtons(m: RibbonMetrics, color: String, rules: String, onSet: (String?, String?) -> Unit) {
    val p = pal()
    var open by remember { mutableStateOf<String?>(null) }
    Box {
        val bar = if (color == "none") Color.Transparent else PagePalettes.tinted(p, color).bg
        EdRibbonButton(Ic.paintBucket, m, true, open == "colour", false, bar, "rb-page-colour") { open = if (open == "colour") null else "colour" }
        if (open == "colour") {
            RibbonPopup(m, { open = null }) {
                PageColorMenu(color, p) { c ->
                    open = null
                    PageSettingsRules.colorChange(color, c)?.let { onSet(it, null) }
                }
            }
        }
    }
    Box {
        EdRibbonButton(Ic.rows3, m, true, open == "rules", false, null, "rb-rule-lines") { open = if (open == "rules") null else "rules" }
        if (open == "rules") {
            RibbonPopup(m, { open = null }) {
                RuleLinesMenu(rules, p) { r ->
                    open = null
                    PageSettingsRules.rulesChange(rules, r)?.let { onSet(null, it) }
                }
            }
        }
    }
}
