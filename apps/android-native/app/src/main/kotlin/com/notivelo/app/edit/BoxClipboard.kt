package com.notivelo.app.edit

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject

/** The device's clipboard, as far as boxes need it: write a copy (readable text, with the clip beside it), read the clip back, say whether it holds one. */
interface SystemClip {
    fun write(text: String, clipJson: String)
    fun readJson(): String?
    fun hasJson(): Boolean

    /** Called when the system clipboard changes (another app copied, or we did). */
    var onChanged: () -> Unit
}

/**
 * The box clipboard (the web's `boxClipboard.ts`, Apple's `BoxClipboard`): the clip JSON the core made for copied or cut boxes
 * (`LivePage.boxesJson`); Paste gives it back to `pasteBoxes`. It is kept in the app and also put on the system clipboard: the readable text
 * of the boxes as plain text (so it pastes into any app) with the clip in the clip's extras (so it pastes as boxes here, on another page or in
 * another window of the app). Compose state, so Paste enables when something is copied.
 */
object BoxClipboard {
    var json by mutableStateOf<String?>(null)
        private set

    private var system: SystemClip? = null

    /** The system clipboard holds boxes (kept up to date by [SystemClip.onChanged]). */
    private var systemHasBoxes by mutableStateOf(false)

    val canPaste: Boolean get() = json != null || systemHasBoxes

    /** Connect the device's clipboard (the app does it once at start). */
    fun attach(clip: SystemClip) {
        system = clip
        systemHasBoxes = clip.hasJson()
        clip.onChanged = { systemHasBoxes = clip.hasJson() }
    }

    fun put(clip: String) {
        json = clip
        try { system?.write(textOf(clip), clip) } catch (e: Exception) { /* the app's own copy still works */ }
    }

    /** What Paste pastes: the clip on the system clipboard (it is the newest copy), else the app's own. */
    fun current(): String? = (try { system?.readJson() } catch (e: Exception) { null }) ?: json

    fun clear() {
        json = null
    }

    /** The plain text of a clip (`text` of the core's JSON: one line per block, boxes apart by a blank line). */
    fun textOf(clip: String): String = try { JSONObject(clip).optString("text") } catch (e: Exception) { "" }

    /** The HTML of a clip (`html` of the core's JSON: the boxes' blocks for other apps), or "" when it has none. */
    fun htmlOf(clip: String): String = try { JSONObject(clip).optString("html") } catch (e: Exception) { "" }

    /** The tasks on a clip's task lines (subtasks too), in order: copied before a paste or duplicate, trashed with deleted boxes. */
    fun taskIdsOf(clip: String): List<String> {
        val out = mutableListOf<String>()
        fun walk(v: Any?) {
            when (v) {
                is JSONObject -> {
                    if (v.optString("type") == "taskRef") {
                        val id = v.optJSONObject("attrs")?.optString("taskId").orEmpty()
                        if (id.isNotEmpty() && id !in out) out.add(id)
                    }
                    walk(v.opt("content"))
                    walk(v.opt("boxes"))
                }
                is org.json.JSONArray -> for (i in 0 until v.length()) walk(v.opt(i))
            }
        }
        try { walk(if (clip.trimStart().startsWith("[")) org.json.JSONArray(clip) else JSONObject(clip)) } catch (e: Exception) { }
        return out
    }

    /** Whether the clip came from a cut: its first paste moves the tasks (later pastes copy them), as on the web. */
    fun isCut(clip: String): Boolean = try { JSONObject(clip).optBoolean("cut") } catch (e: Exception) { false }

    /** The clip with its cut flag set. */
    fun withCut(clip: String, cut: Boolean): String = try { JSONObject(clip).put("cut", cut).toString() } catch (e: Exception) { clip }

    /** Test seam: forget the device clipboard. */
    internal fun detach() { system = null; systemHasBoxes = false; json = null }
}
