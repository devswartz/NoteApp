package com.notivelo.app.data

/**
 * The BDD test hooks (docs/testing/bdd.md, section 6). Debug builds only: MainActivity reads them only with `--es source bdd` on a
 * debuggable build. The BDD driver (androidTest, com.notivelo.app.bdd) runs in the app's process, so it sets these directly:
 *
 *  - [fixture] and [fixtureFile]: features/fixtures/sample-data.json and the fixture files (read from the androidTest assets);
 *  - `bdd_session` (intent extra): each session gets its own [BddBackend] and session store, kept for the process, so a restart
 *    (ActivityScenario.close + launch with the same session) keeps the scenario's data and settings, and a new session starts from
 *    the sample data again;
 *  - [nextPicks]: the next open-file dialogs return these files instead of showing a system picker.
 */
object BddHooks {
    /** sample-data.json as text; null until the driver sets it. */
    @Volatile var fixture: String? = null

    /** A fixture file by name (sample.png, Quarterly report.pdf); null when there is none. */
    @Volatile var fixtureFile: (String) -> ByteArray? = { null }

    /**
     * BDD mode only (null otherwise): the newest editor input events (caret keys, the IME's calls and where the caret went), shown
     * as `trace=` in the page readout so a failed caret step says who moved the caret.
     */
    @Volatile var traceLog: ArrayDeque<String>? = null

    fun trace(entry: () -> String) {
        val t = traceLog ?: return
        synchronized(t) {
            t.addLast(entry().replace(';', ',').replace('=', ':'))
            while (t.size > 16) t.removeFirst()
        }
    }

    fun traceText(): String = traceLog?.let { t -> synchronized(t) { t.joinToString("|") } } ?: ""

    /** File names (fixtures) the next open-file dialogs return, in order. */
    val nextPicks: ArrayDeque<String> = ArrayDeque()

    class Session(val backend: BddBackend, val store: MemorySessionStore) {
        /** The app has opened its first page (Welcome) once; a restart keeps what was open. */
        var started = false
    }

    private val sessions = HashMap<String, Session>()

    @Synchronized
    fun session(id: String): Session = sessions.getOrPut(id) {
        if (traceLog == null) traceLog = ArrayDeque()
        val json = fixture ?: throw IllegalStateException("BDD mode needs BddHooks.fixture (the BDD driver sets it)")
        Session(BddBackend(json) { fixtureFile(it) }, MemorySessionStore(refreshToken = BddBackend.TOKEN, theme = "light"))
    }

    @Synchronized
    fun existing(id: String): Session? = sessions[id]

    @Synchronized
    fun forget(id: String) {
        sessions.remove(id)
    }

    /** The next picked file, or null to show the system picker. */
    @Synchronized
    fun takePick(): Pair<String, ByteArray>? {
        val name = nextPicks.removeFirstOrNull() ?: return null
        val bytes = fixtureFile(name) ?: return null
        return name to bytes
    }
}
