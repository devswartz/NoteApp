package com.notivelo.app.edit

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle

/** [SystemClip] on the Android clipboard: plain text for other apps, the clip JSON in the clip description's extras. Reading the description does not count as reading the clipboard. */
class AndroidSystemClip(context: Context) : SystemClip {
    private val manager = context.applicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    override var onChanged: () -> Unit = {}

    init {
        manager.addPrimaryClipChangedListener { onChanged() }
    }

    override fun write(text: String, clipJson: String) {
        val clip = ClipData.newPlainText(LABEL, text)
        clip.description.extras = PersistableBundle().apply { putString(KEY, clipJson) }
        manager.setPrimaryClip(clip)
    }

    override fun readJson(): String? =
        if (manager.hasPrimaryClip()) manager.primaryClipDescription?.extras?.getString(KEY) else null

    override fun hasJson(): Boolean = readJson() != null

    private companion object {
        const val LABEL = "Notivelo boxes"
        const val KEY = "com.notivelo.boxes"
    }
}
