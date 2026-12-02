package com.notivelo.app.ui.settings

import androidx.compose.ui.graphics.Color
import com.notivelo.app.look.Palette
import com.notivelo.app.look.ThemeMode

/** One accent colour of Settings > Appearance (`ACCENTS` in `src/store/ui.ts`, values from `src/styles/accents.css`). Blue is the palette's own. */
class AccentDef(
    val id: String,
    val label: String,
    val swatch: Color,
    /** accent, accent-hover, accent-solid, accent-solid-hover, accent-inverse on the light palette. */
    val light: List<Color>,
    /** The same on the dark palette. */
    val dark: List<Color>,
)

object Accents {
    const val DEFAULT = "blue"

    val all: List<AccentDef> = listOf(
        AccentDef("blue", "Blue", Color(0xFF4F46E5), listOf(), listOf()),
        AccentDef(
            "purple", "Purple", Color(0xFF9333EA),
            listOf(Color(0xFF7E22CE), Color(0xFF6B21A8), Color(0xFF7E22CE), Color(0xFF6B21A8), Color(0xFFC084FC)),
            listOf(Color(0xFFC084FC), Color(0xFFD8B4FE), Color(0xFF9333EA), Color(0xFF7E22CE), Color(0xFF7E22CE)),
        ),
        AccentDef(
            "teal", "Teal", Color(0xFF0D9488),
            listOf(Color(0xFF0D6D65), Color(0xFF115E59), Color(0xFF0D6D65), Color(0xFF115E59), Color(0xFF2DD4BF)),
            listOf(Color(0xFF2DD4BF), Color(0xFF5EEAD4), Color(0xFF0F766E), Color(0xFF115E59), Color(0xFF0D6D65)),
        ),
        AccentDef(
            "green", "Green", Color(0xFF16A34A),
            listOf(Color(0xFF13733A), Color(0xFF166534), Color(0xFF13733A), Color(0xFF166534), Color(0xFF4ADE80)),
            listOf(Color(0xFF4ADE80), Color(0xFF86EFAC), Color(0xFF15803D), Color(0xFF166534), Color(0xFF13733A)),
        ),
        AccentDef(
            "orange", "Orange", Color(0xFFEA580C),
            listOf(Color(0xFFB53D0B), Color(0xFF9A3412), Color(0xFFB53D0B), Color(0xFF9A3412), Color(0xFFFB923C)),
            listOf(Color(0xFFFB923C), Color(0xFFFDBA74), Color(0xFFC2410C), Color(0xFF9A3412), Color(0xFFB53D0B)),
        ),
        AccentDef(
            "red", "Red", Color(0xFFDC2626),
            listOf(Color(0xFFB91C1C), Color(0xFF991B1B), Color(0xFFB91C1C), Color(0xFF991B1B), Color(0xFFFB8585)),
            listOf(Color(0xFFFB8585), Color(0xFFFCA5A5), Color(0xFFB91C1C), Color(0xFF991B1B), Color(0xFFB91C1C)),
        ),
        AccentDef(
            "pink", "Pink", Color(0xFFDB2777),
            listOf(Color(0xFFBE185D), Color(0xFF9D174D), Color(0xFFBE185D), Color(0xFF9D174D), Color(0xFFF472B6)),
            listOf(Color(0xFFF472B6), Color(0xFFF9A8D4), Color(0xFFBE185D), Color(0xFF9D174D), Color(0xFFBE185D)),
        ),
        AccentDef(
            "graphite", "Graphite", Color(0xFF52525B),
            listOf(Color(0xFF3F3F46), Color(0xFF27272A), Color(0xFF3F3F46), Color(0xFF27272A), Color(0xFFA1A1AA)),
            listOf(Color(0xFFA1A1AA), Color(0xFFD4D4D8), Color(0xFF52525B), Color(0xFF3F3F46), Color(0xFF3F3F46)),
        ),
    )

    /** The accent with this id; blue for anything unknown (a stored value from another version). */
    fun byId(id: String?): AccentDef = all.firstOrNull { it.id == id } ?: all.first()

    /** The theme name as stored on the device (`light`, `dark`, `hybrid`, `system`); Hybrid for anything else. */
    fun themeMode(name: String?): ThemeMode = when (name) {
        "light" -> ThemeMode.Light
        "dark" -> ThemeMode.Dark
        "system" -> ThemeMode.System
        else -> ThemeMode.Hybrid
    }

    val themes = listOf("light", "dark", "hybrid", "system")

    /** [base] with the accent's colours; unchanged for blue (the palette's own) and for anything unknown. */
    fun apply(base: Palette, accent: String?): Palette {
        val def = byId(accent)
        val set = if (base.dark) def.dark else def.light
        if (set.size < 5) return base
        val a = set[0]
        return Palette(
            base.dark, base.bg, base.bgSubtle, base.bgSidebar, base.bgHover, base.bgPressed,
            a.copy(alpha = if (base.dark) .15f else .09f),
            base.bgElevated, base.bgOverlay, base.bgInverse, base.border, base.borderStrong,
            base.text, base.text2, base.textMuted, base.textPlaceholder, base.textInverse, base.textOnAccent,
            a, set[1], a.copy(alpha = if (base.dark) .15f else .10f), set[2], set[3], set[4],
            base.danger, base.success, base.warn, base.p1, base.p2, base.p3, base.shadow, base.shadowLg,
        )
    }
}
