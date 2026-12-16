package com.notivelo.app.edit

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle
import com.notivelo.core.TaskClipData

/** The device's clipboard as the task clipboard needs it: write the three forms, read the JSON and HTML back, hear other copies. */
interface TaskSystemClip {
    fun write(d: TaskClipData)

    /** The JSON (our mime or extras) and the HTML on the clipboard; null when it holds nothing of ours (no JSON, no `data-nv-clip`). */
    fun read(): Pair<String, String>?

    /** Something else was copied (here or in another app): the pending cut ends. Not called for our own writes. */
    var onOtherCopy: () -> Unit
}

/**
 * The task clipboard on the system clipboard (the core's `task_clipboard`, Apple's `TaskPasteboard`): plain text for other apps, the
 * HTML with the payload in `data-nv-clip` (what every app of ours reads), and the payload JSON as its own mime type and in the clip
 * description's extras (reading the description doesn't count as reading the clipboard).
 */
object TaskClipboard {
    const val MIME = "application/x-notivelo-clip"
    const val KEY = "com.notivelo.clip"

    private var system: TaskSystemClip? = null

    /** Another copy ends the pending cut (set by the view model). */
    var onOtherCopy: () -> Unit = {}

    /** Connect the device's clipboard (the app does it once at start). */
    fun attach(clip: TaskSystemClip) {
        system = clip
        clip.onOtherCopy = { onOtherCopy() }
    }

    fun put(d: TaskClipData) {
        try { system?.write(d) } catch (e: Exception) { /* the paste then finds nothing of ours */ }
    }

    fun read(): Pair<String, String>? = try { system?.read() } catch (e: Exception) { null }

    /** Test seam. */
    internal fun detach() { system = null }
}

class AndroidTaskClip(context: Context) : TaskSystemClip {
    private val manager = context.applicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    override var onOtherCopy: () -> Unit = {}
    private var writing = false

    init {
        manager.addPrimaryClipChangedListener { if (!writing) onOtherCopy() }
    }

    override fun write(d: TaskClipData) {
        val desc = ClipDescription("Notivelo tasks", arrayOf(ClipDescription.MIMETYPE_TEXT_PLAIN, ClipDescription.MIMETYPE_TEXT_HTML, TaskClipboard.MIME))
        desc.extras = PersistableBundle().apply { putString(TaskClipboard.KEY, d.json) }
        val clip = ClipData(desc, ClipData.Item(d.text, d.html))
        writing = true
        try {
            manager.setPrimaryClip(clip)
        } finally {
            // The listener runs on this (main) thread after setPrimaryClip returns; let it pass first.
            android.os.Handler(android.os.Looper.getMainLooper()).post { writing = false }
        }
    }

    override fun read(): Pair<String, String>? {
        if (!manager.hasPrimaryClip()) return null
        val desc = manager.primaryClipDescription ?: return null
        val json = desc.extras?.getString(TaskClipboard.KEY).orEmpty()
        if (json.isNotEmpty()) return json to ""
        if (!desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML)) return null
        val html = manager.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.htmlText.orEmpty()
        return if (html.contains("data-nv-clip")) "" to html else null
    }
}
