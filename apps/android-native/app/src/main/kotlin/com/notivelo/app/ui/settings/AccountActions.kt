package com.notivelo.app.ui.settings

/** What Settings, the inbox and the workspace screens can ask for. [AccountController] does them; the look scenes use [NoAccountActions]. */
interface AccountActions {
    fun setTheme(theme: String) {}
    fun setAccent(accent: String) {}
}

object NoAccountActions : AccountActions
