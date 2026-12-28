package com.notivelo.app.ui.auth

import androidx.compose.runtime.Immutable

/** The "Check your email" screen's state (the web's `CheckEmail.tsx`): what the last Resend / "I've verified" said, and the Resend countdown. */
@Immutable
data class AuthState(
    val sending: Boolean = false,
    val checking: Boolean = false,
    val info: String? = null,
    val error: String? = null,
    /** Seconds until Resend works again (the web's 60 s). */
    val cooldown: Int = 0,
    /** The 6-digit code typed so far (digits only). */
    val code: String = "",
    /** The code is being checked. */
    val confirming: Boolean = false,
    /** The emailed invite link is confirming the address (`verifyInvite`). */
    val joining: Boolean = false,
    /** "Sign in with <coreName>": set only when the server advertises the Universal Core for the apps. */
    val coreName: String? = null,
    /** The email + password form (false once the server has switched to the core only). */
    val passwords: Boolean = true,
    /** "Create account" on the first screen when accounts are made at the core. */
    val coreSignUp: com.notivelo.app.data.CoreSignUp = com.notivelo.app.data.CoreSignUp.OFF,
    /** Just signed in through "Create account": the shell says which account this is, with Sign out (SignedInAsToast). */
    val signedUp: Boolean = false,
)

/** The app's registered redirect for core sign-in (the manifest's intent filter for this scheme). */
const val CORE_REDIRECT_URI = "com.devswartz.notivelo:/oauth/callback"
const val CORE_CALLBACK_PREFIX = "com.devswartz.notivelo:"

/** Sign-up and email confirmation (see [AuthController]). */
interface AuthActions {
    fun register(server: String, name: String, email: String, password: String) {}
    fun resendVerification() {}
    fun recheckVerified() {}
    /** The code field changed: digits only, at most 6 kept. */
    fun setCode(code: String) {}
    /** Confirm with the 6-digit code from the email (`POST /auth/verify-code`). */
    fun confirmCode() {}
    /** Drop the sign-in error (switching between Sign in and Create account). */
    fun clearError() {}
    /** The "Signed in as …" toast after "Create account" was closed or used. */
    fun dismissSignedUp() {}
    /** Ask [server] whether to show "Sign in with <core>" (AuthState.coreName). */
    fun loadCoreSignIn(server: String) {}
    /** Start a core sign-in; [open] shows the URL in the browser. */
    fun startCoreSignIn(server: String, open: (String) -> Unit) {}
    /** Start a core sign-up ("Create account"); [open] shows the URL in the browser. */
    fun startCoreSignUp(server: String, open: (String) -> Unit) {}
    /** The browser came back to the app with [callbackUrl] (MainActivity). */
    fun finishCoreSignIn(callbackUrl: String) {}
}

object NoAuthActions : AuthActions

const val RESEND_COOLDOWN_S = 60

/** What the code field keeps of what was typed or pasted: its digits, at most 6. */
fun codeDigits(text: String): String = text.filter { it in '0'..'9' }.take(6)

/** The web's register form rules (`Login.tsx`): a name, an address and an 8 to 72 character password. Null when fine. */
fun registerError(name: String, email: String, password: String): String? = when {
    name.isBlank() -> "Enter your name."
    !looksLikeEmail(email.trim()) -> "Enter a valid email address."
    password.length < 8 -> "Use at least 8 characters for the password."
    password.length > 72 -> "Use at most 72 characters for the password."
    else -> null
}

private val EMAIL = Regex("""^[^\s@]+@[^\s@]+\.[^\s@]+$""")

fun looksLikeEmail(e: String): Boolean = e.length <= 254 && EMAIL.matches(e)

/** An address on the web app of [server] (Terms, Privacy, Support open there). */
fun webUrl(server: String, path: String): String = server.trim().trimEnd('/') + path

/** The web form for a forgotten password, with the address filled in when it looks right (the reset link in the email opens the web too). */
fun forgotUrl(server: String, email: String): String {
    val base = server.trim().trimEnd('/')
    val e = email.trim().takeIf { looksLikeEmail(it) }
    return base + "/login?mode=forgot" + (e?.let { "&email=" + java.net.URLEncoder.encode(it, "UTF-8") } ?: "")
}
