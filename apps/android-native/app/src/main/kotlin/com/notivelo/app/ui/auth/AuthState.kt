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
)

/** Sign-up and email confirmation (see [AuthController]). */
interface AuthActions {
    fun register(server: String, name: String, email: String, password: String) {}
    fun resendVerification() {}
    fun recheckVerified() {}
    /** Drop the sign-in error (switching between Sign in and Create account). */
    fun clearError() {}
}

object NoAuthActions : AuthActions

const val RESEND_COOLDOWN_S = 60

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
