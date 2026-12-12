package com.notivelo.app

import com.notivelo.app.edit.BoxClipboard
import com.notivelo.app.edit.SystemClip
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Boxes on the system clipboard (row 97): readable text out, the clip kept beside it, pasted back from there. */
class SystemClipTest {
    private class FakeClip : SystemClip {
        var text: String? = null
        var json: String? = null
        override var onChanged: () -> Unit = {}
        override fun write(text: String, clipJson: String) { this.text = text; json = clipJson; onChanged() }
        override fun readJson(): String? = json
        override fun hasJson(): Boolean = json != null

        /** Another app copies plain text. */
        fun otherAppCopies(text: String) { this.text = text; json = null; onChanged() }
    }

    @After fun tearDown() { BoxClipboard.detach() }

    private val clip = """{"boxes":[{"x":1}],"text":"Hello\nworld\n\nSecond box","cut":false}"""

    @Test fun `the text of a clip is what other apps get`() {
        assertEquals("Hello\nworld\n\nSecond box", BoxClipboard.textOf(clip))
        assertEquals("", BoxClipboard.textOf("not json"))
    }

    @Test fun `copying writes text and the clip to the system clipboard`() {
        val fake = FakeClip()
        BoxClipboard.attach(fake)
        assertFalse(BoxClipboard.canPaste)
        BoxClipboard.put(clip)
        assertEquals("Hello\nworld\n\nSecond box", fake.text)
        assertEquals(clip, fake.json)
        assertTrue(BoxClipboard.canPaste)
        assertEquals(clip, BoxClipboard.current())
    }

    @Test fun `boxes copied elsewhere in the app's clipboard enable paste and are pasted from there`() {
        val fake = FakeClip().apply { json = clip }
        BoxClipboard.attach(fake)
        assertTrue(BoxClipboard.canPaste)
        assertEquals(clip, BoxClipboard.current())
        // Another app copies text: the app's own copy is still pasted.
        BoxClipboard.put("""{"boxes":[],"text":"mine"}""")
        fake.otherAppCopies("plain")
        assertEquals("""{"boxes":[],"text":"mine"}""", BoxClipboard.current())
    }

    @Test fun `without a system clipboard the app keeps its own`() {
        BoxClipboard.put(clip)
        assertEquals(clip, BoxClipboard.current())
        BoxClipboard.clear()
        assertNull(BoxClipboard.current())
        assertFalse(BoxClipboard.canPaste)
    }
}
