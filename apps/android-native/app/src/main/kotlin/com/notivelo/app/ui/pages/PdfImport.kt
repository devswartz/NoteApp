package com.notivelo.app.ui.pages

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import com.notivelo.app.media.PickedFiles
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Import PDF… (the page and section menus; the web's `importPdfAsPage`, src/printout/importPdf.ts and render.ts, Apple's
 * `PrintoutImport.swift`): each page of the PDF rendered once to an image (2 image pixels per page px, page px 96 per inch, at
 * most 4096 px a side, on white, PNG or JPEG when the PNG is big), so the page can show it as a printout.
 */
object PdfImport {
    /** Image pixels per page px (`RENDER_SCALE`). */
    const val RENDER_SCALE = 2f

    /** Longest side of a rendered page (`MAX_SIDE`). */
    const val MAX_SIDE = 4096f

    /** A PNG bigger than this is stored as JPEG (`PNG_LIMIT`). */
    const val PNG_LIMIT = 1_536 * 1024

    /** `MAX_PRINTOUT_MB`. */
    const val MAX_MB = 25

    /** One rendered page: its image file and its size as displayed (PDF points). */
    class Sheet(val data: ByteArray, val ext: String, val pw: Double, val ph: Double)

    /** What reading the PDF gave: its pages (up to the limit) and how many it has, or why it could not be read. */
    sealed interface Rendered {
        class Pages(val sheets: List<Sheet>, val total: Int) : Rendered
        class Problem(val text: String) : Rendered
    }

    fun isPdf(name: String, bytes: ByteArray): Boolean =
        name.substringAfterLast('.', "").equals("pdf", ignoreCase = true) ||
            (bytes.size >= 4 && bytes[0] == '%'.code.toByte() && bytes[1] == 'P'.code.toByte() && bytes[2] == 'D'.code.toByte() && bytes[3] == 'F'.code.toByte())

    /** "Form v2.final.pdf" → "Form v2.final" (`titleFromFileName`); "Untitled" for nothing. */
    fun title(name: String): String {
        val dot = name.lastIndexOf('.')
        val base = if (dot > 0) name.substring(0, dot) else name
        return base.trim().ifEmpty { "Untitled" }
    }

    /** The image's pixel size for a page of [pw] x [ph] points. */
    fun pixelSize(pw: Double, ph: Double): Pair<Int, Int> {
        var scale = 96.0 / 72.0 * RENDER_SCALE
        val longest = max(pw, ph) * scale
        if (longest > MAX_SIDE) scale *= MAX_SIDE / longest
        return max((pw * scale).roundToInt(), 1) to max((ph * scale).roundToInt(), 1)
    }

    /** Every page (up to [limit]) as an image. Blocking: a background thread. [scratch] holds the PDF while it is read. */
    fun render(name: String, bytes: ByteArray, limit: Int, scratch: File): Rendered {
        val unreadable = Rendered.Problem("This file could not be read as a PDF.")
        val file = File(scratch, "import-${System.nanoTime()}.pdf")
        try {
            file.parentFile?.mkdirs()
            file.writeBytes(bytes)
            val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
            val renderer = try {
                PdfRenderer(fd)
            } catch (e: SecurityException) {
                fd.close()
                return Rendered.Problem("This PDF is password-protected. Remove the password, then insert it again.")
            } catch (e: Exception) {
                fd.close()
                return unreadable
            }
            renderer.use { r ->
                val total = r.pageCount
                if (total <= 0) return Rendered.Problem("“$name” has no pages")
                val sheets = ArrayList<Sheet>()
                for (i in 0 until minOf(total, max(limit, 1))) {
                    val sheet = try {
                        r.openPage(i).use { page -> renderPage(page) }
                    } catch (e: Exception) {
                        null
                    }
                    if (sheet != null) sheets += sheet
                }
                return if (sheets.isEmpty()) unreadable else Rendered.Pages(sheets, total)
            }
        } catch (e: Exception) {
            return unreadable
        } catch (e: OutOfMemoryError) {
            return unreadable
        } finally {
            file.delete()
        }
    }

    /** One page on white, as PNG (JPEG when the PNG would be big). PdfRenderer's page size is in points, rotation applied. */
    private fun renderPage(page: PdfRenderer.Page): Sheet? {
        val pw = Math.round(page.width * 100.0) / 100.0
        val ph = Math.round(page.height * 100.0) / 100.0
        if (pw <= 0 || ph <= 0) return null
        val (w, h) = pixelSize(pw, ph)
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        try {
            bitmap.eraseColor(Color.WHITE)
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            val png = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, png)
            if (png.size() <= PNG_LIMIT) return Sheet(png.toByteArray(), "png", pw, ph)
            val jpg = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.JPEG, 85, jpg)
            return Sheet(jpg.toByteArray(), "jpg", pw, ph)
        } finally {
            bitmap.recycle()
        }
    }
}

/** Opens the system picker for Import PDF… ([PagesState.pdfRequest]) and hands the picked file on; hosted with the tree dialogs. */
@Composable
fun PdfImportHost(state: PagesState, pages: PagesActions) {
    // The look shots (Paparazzi) have no activity result registry; there is nothing to pick there.
    if (androidx.activity.compose.LocalActivityResultRegistryOwner.current == null) return
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val request = state.pdfRequest
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val section = state.pdfRequest
        pages.clearPdfRequest()
        if (section != null && uri != null) {
            scope.launch {
                val file = withContext(Dispatchers.IO) { PickedFiles.read(context.contentResolver, uri) }
                if (file != null) pages.importPdfFile(section, file, context.cacheDir)
            }
        }
    }
    LaunchedEffect(request) {
        if (request == null) return@LaunchedEffect
        // BDD (debug builds): the file the scenario queued, as if picked (data/BddHooks.kt).
        val debuggable = context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0
        val queued = if (debuggable) com.notivelo.app.data.BddHooks.takePick() else null
        if (queued != null) {
            pages.clearPdfRequest()
            pages.importPdfFile(request, com.notivelo.app.media.PickedFile(queued.first, queued.second), context.cacheDir)
        } else {
            picker.launch(arrayOf("application/pdf"))
        }
    }
}
