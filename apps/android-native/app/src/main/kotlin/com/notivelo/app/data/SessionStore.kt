package com.notivelo.app.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/** What survives a restart: the server, the refresh token (encrypted), the last workspace and the theme. */
interface SessionStore {
    var server: String
    var refreshToken: String?
    var workspaceId: String?
    var theme: String?
    /** The accent colour id (Settings > Appearance), per device. */
    var accent: String?
        get() = null
        set(value) {}

    /** The key for fingerprint unlock of locked notes ([UnlockKey.encode]), encrypted, per device. */
    var unlockDevice: String?
        get() = null
        set(value) {}

    /** The version whose "new version available" toast was closed, so it is not offered again until a newer one comes out. */
    var dismissedUpdate: String?
        get() = null
        set(value) {}

    /** The favourite pages: one list per device, across every workspace (`ui/pages/Favourites.kt` writes and reads the text). */
    var favourites: String?
        get() = null
        set(value) {}

    /** The pages last opened on this device, newest first (`Favourites.visit`; the sidebar's Recent group). */
    var recentPages: String?
        get() = null
        set(value) {}

    /** Where you were (NavMemory JSON): main area, notebook / section / page, Tasks view, each notebook's last page. Per device. */
    var navMemory: String?
        get() = null
        set(value) {}

    /** The place last visited in each workspace, per person (the core's ws_memory JSON; WorkspaceMemory.kt). Per device. */
    var wsMemory: String?
        get() = null
        set(value) {}

    /** Settings › "When opening a notebook" (NotebookOpen key), per device. */
    var notebookOpen: String?
        get() = null
        set(value) {}

    /** The `createdAt` of the last @mention catch-up this device showed (ISO), per account ([userId]). */
    fun mentionMarker(userId: String): String? = null
    fun setMentionMarker(userId: String, iso: String) {}

    /** An invite link waiting to be finished ([PendingInvite.encode]): kept through sign-out, restarts and the email confirmation. */
    var pendingInvite: String?
        get() = null
        set(value) {}

    /** Page options › "Print page colour" (the web's `printPageColour`): Print keeps the page colour. Off by default, per device. */
    var printPageColour: Boolean
        get() = false
        set(value) {}

    /** The workspace quick add last put a task in (it starts there when several are selected), per device. */
    var lastQuickAddWs: String?
        get() = null
        set(value) {}

    /** When the app last went to the background (epoch ms), so a return after a restart still counts as one (the Catch up summary). */
    var leftAt: Long?
        get() = null
        set(value) {}
}

/** [SessionStore] on EncryptedSharedPreferences (AES-256, key in the Android Keystore). */
class EncryptedSessionStore(context: Context) : SessionStore {
    private val prefs: SharedPreferences = open(context.applicationContext)

    private fun put(key: String, value: String?) {
        prefs.edit().apply { if (value == null) remove(key) else putString(key, value) }.apply()
    }

    override var server: String
        get() = prefs.getString("server", null) ?: DEFAULT_SERVER
        set(v) = put("server", v)
    override var refreshToken: String?
        get() = prefs.getString("refreshToken", null)
        set(v) = put("refreshToken", v)
    override var workspaceId: String?
        get() = prefs.getString("workspaceId", null)
        set(v) = put("workspaceId", v)
    override var theme: String?
        get() = prefs.getString("theme", null)
        set(v) = put("theme", v)
    override var accent: String?
        get() = prefs.getString("accent", null)
        set(v) = put("accent", v)
    override var favourites: String?
        get() = prefs.getString("favourites", null)
        set(v) = put("favourites", v)
    override var recentPages: String?
        get() = prefs.getString("recentPages", null)
        set(v) = put("recentPages", v)
    override var unlockDevice: String?
        get() = prefs.getString("unlockDevice", null)
        set(v) = put("unlockDevice", v)
    override var dismissedUpdate: String?
        get() = prefs.getString("dismissedUpdate", null)
        set(v) = put("dismissedUpdate", v)
    override var navMemory: String?
        get() = prefs.getString("navMemory", null)
        set(v) = put("navMemory", v)
    override var wsMemory: String?
        get() = prefs.getString("wsMemory", null)
        set(v) = put("wsMemory", v)
    override var notebookOpen: String?
        get() = prefs.getString("notebookOpen", null)
        set(v) = put("notebookOpen", v)
    override fun mentionMarker(userId: String): String? = prefs.getString("mentionSeen:$userId", null)
    override fun setMentionMarker(userId: String, iso: String) = put("mentionSeen:$userId", iso)
    override var pendingInvite: String?
        get() = prefs.getString("pendingInvite", null)
        set(v) = put("pendingInvite", v)
    override var printPageColour: Boolean
        get() = prefs.getString("printPageColour", null) == "1"
        set(v) = put("printPageColour", if (v) "1" else null)
    override var lastQuickAddWs: String?
        get() = prefs.getString("lastQuickAddWs", null)
        set(v) = put("lastQuickAddWs", v)
    override var leftAt: Long?
        get() = prefs.getString("leftAt", null)?.toLongOrNull()
        set(v) = put("leftAt", v?.toString())

    private companion object {
        const val FILE = "notivelo_session"

        fun create(context: Context): SharedPreferences {
            val key = MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
            return EncryptedSharedPreferences.create(
                context,
                FILE,
                key,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
            )
        }

        /** A keystore that lost its key (a restored device, wiped credentials) cannot open the old file: start fresh, signed out. */
        fun open(context: Context): SharedPreferences = try {
            create(context)
        } catch (e: Exception) {
            context.deleteSharedPreferences(FILE)
            create(context)
        }
    }
}
