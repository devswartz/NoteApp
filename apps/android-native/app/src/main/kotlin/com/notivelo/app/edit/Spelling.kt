package com.notivelo.app.edit

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.textservice.SentenceSuggestionsInfo
import android.view.textservice.SpellCheckerSession
import android.view.textservice.SuggestionsInfo
import android.view.textservice.TextInfo
import android.view.textservice.TextServicesManager
import com.notivelo.core.ViewLine
import java.util.Locale

/** A word the spell checker flagged: view offsets [from, to) and up to 5 suggestions. */
data class SpellIssue(val from: Int, val to: Int, val suggestions: List<String>)

/**
 * Spelling in the edited box (the web gets the browser's): the box's text goes to the system spell checker a line at a time
 * (`TextServicesManager`, the service the keyboard's suggestions come from); flagged words are drawn with a red underline, and
 * a tap on one offers the suggestions in the selection menu (`replaceRange`, one undo step, as autocorrect). The text the
 * checker sees and the mapping back are pure, for the tests.
 */
object Spelling {
    /** One line of text for the checker, with where it starts in the view's text. */
    data class Chunk(val offset: Int, val text: String)

    /** Kinds whose text is not prose: no spelling marks (code, as the web's code blocks with `spellcheck=false`). */
    private val SKIP = setOf("codeBlock")

    /**
     * The checker's input: each text line of [lines] (not code), with objects (U+FFFC) and hard breaks (U+2028) as spaces so
     * offsets stay the view's; blank lines left out.
     */
    fun chunks(text: String, lines: List<ViewLine>): List<Chunk> = lines.mapNotNull { l ->
        if (!l.isText || l.kind in SKIP || l.containers.contains("codeBlock")) return@mapNotNull null
        val a = l.offset.toInt().coerceIn(0, text.length)
        val b = (a + l.len.toInt()).coerceIn(a, text.length)
        val t = text.substring(a, b).replace('￼', ' ').replace(' ', ' ')
        if (t.isBlank()) null else Chunk(a, t)
    }

    /** A flagged stretch of chunk [c] ([start], [length] in the chunk) as an issue in view offsets; null if it falls outside. */
    fun issue(c: Chunk, start: Int, length: Int, suggestions: List<String>): SpellIssue? {
        if (start < 0 || length <= 0 || start + length > c.text.length) return null
        val word = c.text.substring(start, start + length)
        if (word.isBlank() || word.any { it.isDigit() } || word.contains('/') || word.contains('@')) return null
        return SpellIssue(c.offset + start, c.offset + start + length, suggestions.filter { it.isNotBlank() && it != word }.distinct().take(5))
    }

    /** The issue under view offset [o] (the caret inside the word, or at its end). */
    fun at(issues: List<SpellIssue>, o: Int): SpellIssue? = issues.firstOrNull { o >= it.from && o <= it.to }

    /** Issues still valid while the user types at [caret]: the word being typed is not marked (Android's TextView does the same). */
    fun visible(issues: List<SpellIssue>, caret: Int, typing: Boolean): List<SpellIssue> =
        if (!typing) issues else issues.filter { caret < it.from || caret > it.to }
}

/**
 * The checker session for one box view: [check] sends the text (after a short pause), [onIssues] gets what came back on the main
 * thread. No checker on the device (or spelling turned off in the system settings): nothing is marked.
 */
class BoxSpellChecker(context: Context, private val onIssues: (Long, List<SpellIssue>) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private var generation = 0
    private var pending: Runnable? = null
    private var chunks: List<Spelling.Chunk> = emptyList()
    private var revision = 0L

    private val session: SpellCheckerSession? = try {
        val tsm = context.getSystemService(Context.TEXT_SERVICES_MANAGER_SERVICE) as? TextServicesManager
        @Suppress("DEPRECATION")
        tsm?.newSpellCheckerSession(null, Locale.getDefault(), listener(), true)
    } catch (e: Exception) {
        null
    }

    private fun listener() = object : SpellCheckerSession.SpellCheckerSessionListener {
        override fun onGetSuggestions(results: Array<out SuggestionsInfo>?) {}

        override fun onGetSentenceSuggestions(results: Array<out SentenceSuggestionsInfo>?) {
            val gen = generation
            val sent = chunks
            val rev = revision
            val out = mutableListOf<SpellIssue>()
            results.orEmpty().forEachIndexed { i, s ->
                if (s == null) return@forEachIndexed
                for (k in 0 until s.suggestionsCount) {
                    val info = s.getSuggestionsInfoAt(k) ?: continue
                    if (info.sequence != gen) return
                    val idx = if (info.cookie in sent.indices) info.cookie else i
                    val c = sent.getOrNull(idx) ?: continue
                    val attrs = info.suggestionsAttributes
                    if (attrs and SuggestionsInfo.RESULT_ATTR_LOOKS_LIKE_TYPO == 0) continue
                    if (attrs and SuggestionsInfo.RESULT_ATTR_IN_THE_DICTIONARY != 0) continue
                    val words = (0 until maxOf(0, info.suggestionsCount)).mapNotNull { info.getSuggestionAt(it) }
                    Spelling.issue(c, s.getOffsetAt(k), s.getLengthAt(k), words)?.let { out += it }
                }
            }
            main.post { onIssues(rev, out) }
        }
    }

    /** Check [text] (its line table [lines], text revision [rev]) after a 500 ms pause; a newer call replaces it. */
    fun check(text: String, lines: List<ViewLine>, rev: Long) {
        val s = session ?: return
        pending?.let { main.removeCallbacks(it) }
        val run = Runnable {
            pending = null
            val cs = Spelling.chunks(text, lines)
            generation++
            chunks = cs
            revision = rev
            if (cs.isEmpty()) {
                onIssues(rev, emptyList())
                return@Runnable
            }
            try {
                s.getSentenceSuggestions(cs.mapIndexed { i, c -> TextInfo(c.text, i, generation) }.toTypedArray(), 5)
            } catch (e: Exception) {
                // The service went away: no marks.
            }
        }
        pending = run
        main.postDelayed(run, 500)
    }

    fun close() {
        pending?.let { main.removeCallbacks(it) }
        pending = null
        try {
            session?.close()
        } catch (e: Exception) {
        }
    }
}
