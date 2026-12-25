package com.notivelo.app

import com.notivelo.app.media.clearFolder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class MediaFolderTest {
    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun clearingDeletesFilesAndFoldersAndKeepsTheFolder() {
        val dir = tmp.newFolder("media")
        File(dir, "a.png").writeBytes(byteArrayOf(1, 2, 3))
        File(dir, "open/1-0").mkdirs()
        File(dir, "open/1-0/report.pdf").writeBytes(byteArrayOf(4))
        clearFolder(dir)
        assertTrue(dir.isDirectory)
        assertEquals(0, dir.list()!!.size)
    }

    @Test
    fun clearingAFolderThatIsNotThereDoesNothing() {
        clearFolder(File(tmp.root, "missing"))
    }
}
