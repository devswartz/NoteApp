package com.notivelo.app.ui.settings

/** What Settings, the inbox and the workspace screens can ask for. [AccountController] does them; the look scenes use [NoAccountActions]. */
interface AccountActions {
    fun setTheme(theme: String) {}
    fun setAccent(accent: String) {}

    /** Password: change it (the server signs the other devices out; this one keeps a new session). */
    fun changePassword(current: String, next: String) {}

    /** Your data: ask for the zip (it comes back in the state's export file to share, then [clearExport]). */
    fun exportMyData() {}
    fun clearExport() {}

    /** Delete account: the confirm dialog with what would happen, and the call with the password. */
    fun openDeleteAccount() {}
    fun closeDeleteAccount() {}
    fun deleteAccount(password: String) {}
}

object NoAccountActions : AccountActions
