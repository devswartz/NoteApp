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

    /** Test seam: forget the device clipboard. */
    internal fun detach() { system = null; systemHasBoxes = false; json = null }
}
