package com.notivelo.app.ui.auth

import java.io.File

/** One uncaught crash kept on the device until it can be sent. */
data class CrashReport(val id: String, val message: String, val stack: String, val source: String?)

/**
 * Error reporting (row 43): an uncaught exception is written to a small file in app-private storage (the process is dying, so
 * nothing is sent then), and the next time the user is signed in the files go to the core's `reportClientError`
 * (`POST /client-errors`, only logged on the server), like the web's `error` reports. At most [KEEP] crashes are kept
 * (newest) and [KEEP] sent per sign-in, so a crash loop cannot flood the server.
 */
class ErrorReports(private val dir: File, val version: String, private val sdk: Int) {
    val userAgent: String get() = userAgentFor(version, sdk)

    init {
        dir.mkdirs()
    }

    /** Writes [t] as a report. Never throws (it runs while the app is crashing). */
    fun record(t: Throwable, thread: String?, now: Long = System.currentTimeMillis()) {
        try {
            val message = oneLine(t.javaClass.name + (t.message?.let { ": $it" } ?: "")).take(MESSAGE_MAX)
            val stack = t.stackTraceToString().take(STACK_MAX)
            File(dir, "crash-$now.txt").writeText(listOf(message, oneLine(thread.orEmpty()), stack).joinToString("\n"))
            prune()
        } catch (e: Exception) {
            // Reporting must not make the crash worse.
        }
    }

    /** The kept reports, oldest first. */
    fun pending(): List<CrashReport> = files().mapNotNull { f ->
        try {
            val lines = f.readText().split("\n", limit = 3)
            if (lines.size < 3 || lines[0].isBlank()) null else CrashReport(f.name, lines[0], lines[2], lines[1].ifBlank { null })
        } catch (e: Exception) {
            null
        }
    }

    fun clear(id: String) {
        File(dir, id).takeIf { it.parentFile == dir }?.delete()
    }

    private fun files(): List<File> = dir.listFiles { f -> f.name.startsWith("crash-") && f.name.endsWith(".txt") }?.sortedBy { it.name } ?: emptyList()

    private fun prune() {
        files().dropLast(KEEP).forEach { it.delete() }
    }

    companion object {
        const val KEEP = 5
        const val MESSAGE_MAX = 1000
        const val STACK_MAX = 8000

        /** The app's reports (set in `NotiveloApp`); none in tests. */
        @Volatile
        var current: ErrorReports? = null

        /** Installs the handler: the report is kept, then the previous handler (the system's crash dialog) runs. */
        fun install(reports: ErrorReports) {
            current = reports
            val previous = Thread.getDefaultUncaughtExceptionHandler()
            Thread.setDefaultUncaughtExceptionHandler { thread, error ->
                reports.record(error, thread.name)
                previous?.uncaughtException(thread, error)
            }
        }
    }
}

private fun oneLine(s: String): String = s.replace("\r", " ").replace("\n", " ")

/** What to send for one kept crash: the web's `error` kind, with the app version and device in the user agent. */
fun userAgentFor(version: String, sdk: Int): String = "Notivelo-Android/$version (Android $sdk)"
