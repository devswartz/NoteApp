package com.notivelo.app.data

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** A newer version of the app, and the page that has it (the Play listing, once there is one). */
data class UpdateOffer(val version: String, val url: String)

/**
 * "A new version is available" (PARITY row 66) for the native Android app. The feed is the desktop apps' `latest.json` (Tauri updater format,
 * written by apps/desktop/scripts/latest-json.mjs); an `android-native` entry in `platforms` with the page to open (`url`, https) says which version
 * is out for this app. No entry (nothing published for Android yet), a version that is not newer, or an unreadable feed: no offer, no message.
 */
object UpdateRules {
    const val FEED_URL = "https://github.com/devswartz/NoteApp/releases/latest/download/latest.json"
    const val PLATFORM = "android-native"

    /** Dotted numbers compared one by one ("1.10" > "1.9"); a leading v, a pre-release or build suffix is ignored; unreadable parts count as 0. */
    fun compare(a: String?, b: String?): Int {
        fun parts(v: String?): List<Long> = (v ?: "").trim().trimStart('v', 'V').substringBefore('+').substringBefore('-').split('.').map { it.toLongOrNull() ?: 0L }
        val x = parts(a)
        val y = parts(b)
        for (i in 0 until maxOf(x.size, y.size)) {
            val c = x.getOrElse(i) { 0L }.compareTo(y.getOrElse(i) { 0L })
            if (c != 0) return c
        }
        return 0
    }

    /** Development builds (0.0.x, or no version) never ask: they would be offered the same update for ever. */
    fun isDev(version: String?): Boolean = compare(version, "0.1") < 0

    /** The offer in [feedJson] for [current], or null. */
    fun pick(feedJson: String?, current: String?): UpdateOffer? {
        if (feedJson.isNullOrBlank() || isDev(current)) return null
        return try {
            val root = JSONObject(feedJson)
            val version = root.optString("version").takeIf { it.isNotBlank() } ?: return null
            val entry = root.optJSONObject("platforms")?.optJSONObject(PLATFORM) ?: return null
            val url = entry.optString("url")
            if (!url.startsWith("https://") || compare(version, current) <= 0) null else UpdateOffer(version.trimStart('v', 'V'), url)
        } catch (e: Exception) {
            null
        }
    }
}

/** Where the feed comes from and which version this build is. Blocking: call from `Dispatchers.IO`. Tests pass a fake. */
interface UpdateSource {
    val currentVersion: String
    fun feed(): String?
}

object NoUpdateSource : UpdateSource {
    override val currentVersion = "0.0.0"
    override fun feed(): String? = null
}

/** The published feed over HTTPS. Any failure is "no feed". */
class HttpUpdateSource(override val currentVersion: String, private val url: String = UpdateRules.FEED_URL) : UpdateSource {
    override fun feed(): String? = try {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 10_000
        c.readTimeout = 15_000
        try {
            if (c.responseCode == 200) c.inputStream.use { it.readBytes().take(MAX_BYTES).toByteArray().toString(Charsets.UTF_8) } else null
        } finally {
            c.disconnect()
        }
    } catch (e: Exception) {
        null
    }

    private companion object { const val MAX_BYTES = 1 shl 20 }
}
