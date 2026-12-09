package com.notivelo.app.system

import android.content.Intent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notivelo.core.Tree

/** What another app shared (Android's ACTION_SEND): its text, the subject it gave (a page's title), a link. */
data class SharedItem(val text: String, val subject: String, val url: String?)

/**
 * What a shared item becomes (today's `shareContent`, Apple's ShareContent): a quick-add line, or a note's title and
 * paragraphs (plus the link as its last line).
 */
class ShareContent(item: SharedItem) {
    val url: String? = item.url?.trim()?.takeIf { it.startsWith("http://", true) || it.startsWith("https://", true) }
    val title: String
    val paragraphs: List<String>
    val quickAdd: String

    init {
        val lines = item.text.lines().map { it.trim() }.filter { it.isNotEmpty() }
        val explicit = item.subject.trim()
        val host = url?.let { u -> try { java.net.URI(u).host } catch (e: Exception) { null } }?.removePrefix("www.").orEmpty()
        val first = lines.firstOrNull().orEmpty()
        val pick = explicit.ifEmpty { first.ifEmpty { host.ifEmpty { "Shared note" } } }
        title = pick.take(120)
        val body = (if (explicit.isEmpty()) lines.drop(1) else lines).toMutableList()
        if (explicit.isEmpty() && first.length > 120) body.add(0, first)
        paragraphs = body
        val head = if (explicit.isEmpty()) first else explicit
        quickAdd = listOfNotNull(head.take(200), url).filter { it.isNotEmpty() }.joinToString(" ")
    }

    /** The note's body as editor JSON (one wide box: a document template), or null when there is nothing but a title. */
    val bodyJson: String?
        get() {
            val blocks = paragraphs.map { """{"type":"paragraph","content":[{"type":"text","text":${json(it)}}]}""" }.toMutableList()
            if (url != null) {
                blocks += """{"type":"paragraph","content":[{"type":"text","text":${json(url)},"marks":[{"type":"link","attrs":{"href":${json(url)}}}]}]}"""
            }
            if (blocks.isEmpty()) return null
            return """{"type":"doc","content":[${blocks.joinToString(",")}]}"""
        }

    companion object {
        fun json(s: String): String {
            val b = StringBuilder("\"")
            for (c in s) {
                when {
                    c == '"' -> b.append("\\\"")
                    c == '\\' -> b.append("\\\\")
                    c == '\n' -> b.append("\\n")
                    c == '\r' -> b.append("\\r")
                    c == '\t' -> b.append("\\t")
                    c < ' ' -> b.append(String.format("\\u%04x", c.code))
                    else -> b.append(c)
                }
            }
            return b.append('"').toString()
        }
    }
}

/** Shares waiting for a choice (Add as task / Save as note) until the app is signed in with a workspace open. */
object ShareIntake {
    var pending by mutableStateOf<SharedItem?>(null)

    /** The item a share hands over: plain text, a subject, and a link when the text is one (or ends with one). */
    fun parse(text: String?, subject: String?): SharedItem? {
        val t = text.orEmpty().trim()
        val s = subject.orEmpty().trim()
        if (t.isEmpty() && s.isEmpty()) return null
        val last = t.split(Regex("\\s+")).lastOrNull().orEmpty()
        val isUrl = last.startsWith("http://", true) || last.startsWith("https://", true)
        val url = if (isUrl) last else null
        val rest = if (isUrl) t.removeSuffix(last).trim() else t
        return SharedItem(rest, s, url)
    }

    /** Keep what an ACTION_SEND intent carries (MainActivity, at launch and on a new intent). */
    fun take(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)
        parse(text, subject)?.let { pending = it }
    }

    /** "Inbox" if there is a section by that name, else the first section (notebook order, then section order). */
    fun inboxSection(tree: Tree): String? {
        val pos = tree.notebooks.associate { it.id to it.position }
        val sections = tree.sections.filter { pos.containsKey(it.notebookId) }
            .sortedWith(compareBy({ pos[it.notebookId] ?: 0.0 }, { it.position }))
        return (sections.firstOrNull { it.name.trim().equals("inbox", ignoreCase = true) } ?: sections.firstOrNull())?.id
    }
}
