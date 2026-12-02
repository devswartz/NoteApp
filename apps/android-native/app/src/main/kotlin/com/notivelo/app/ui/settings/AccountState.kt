package com.notivelo.app.ui.settings

import androidx.compose.runtime.Immutable

/**
 * Everything Settings, the notification inbox and the workspace screens hold that [com.notivelo.app.data.AppState] doesn't already:
 * one value, written by [AccountController] only. Each part has its own field so a screen reads just its own.
 */
@Immutable
data class AccountState(
    /** The theme (`light`, `dark`, `hybrid`, `system`) and accent id, kept per device. */
    val theme: String = "hybrid",
    val accent: String = Accents.DEFAULT,
)
