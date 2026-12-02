package com.notivelo.app.edit

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * The box clipboard (the web's `boxClipboard.ts`, Apple's `BoxClipboard`): the clip JSON the core made for copied or cut boxes
 * (`LivePage.boxesJson`), kept for this run of the app; Paste gives it back to `pasteBoxes`. Compose state, so Paste enables
 * when something is copied. (Apple also puts it on the system pasteboard under its own type; Android keeps it in the app.)
 */
object BoxClipboard {
    var json by mutableStateOf<String?>(null)
        private set

    val canPaste: Boolean get() = json != null

    fun put(clip: String) {
        json = clip
    }

    fun clear() {
        json = null
    }
}
