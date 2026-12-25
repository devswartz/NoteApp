package com.notivelo.app.ui.workspace

/**
 * When unlocked locked pages lock again, as on the web (`src/lib/lockedNotes.ts`): only the person's own activity (touches, keys,
 * typing) keeps the unlock alive, with at most one keep-alive a minute, and after the idle time (5 minutes) with none the pages
 * lock. Before, the keep-alive went out every minute for as long as a locked page was on screen, so a device left alone with the
 * screen on kept the page readable.
 */
object LockIdle {
    enum class Step { Wait, KeepAlive, Lock }

    const val DEFAULT_IDLE_MS = 5 * 60_000L
    /** How often the watch looks (the web's 5 s timer). */
    const val TICK_MS = 5_000L

    /** A clock that only goes forward (milliseconds); the app locks on going to the background, so time asleep does not matter. */
    fun now(): Long = System.nanoTime() / 1_000_000

    @Volatile
    var lastActivity: Long = now()
        private set

    /** A touch, a key or typed text. */
    fun note() {
        lastActivity = now()
    }

    fun next(now: Long, lastActivity: Long, lastKeepAlive: Long, idleMs: Long = DEFAULT_IDLE_MS): Step {
        val idle = if (idleMs <= 0) DEFAULT_IDLE_MS else idleMs
        return when {
            now - lastActivity >= idle -> Step.Lock
            lastActivity > lastKeepAlive && now - lastKeepAlive >= LockText.KEEPALIVE_MS -> Step.KeepAlive
            else -> Step.Wait
        }
    }
}
