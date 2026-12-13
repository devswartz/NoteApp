package com.notivelo.app.ui.page

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import com.notivelo.app.R
import com.notivelo.app.data.ShellActions
import com.notivelo.app.edit.EditorFocus
import com.notivelo.app.edit.LinkEdit
import com.notivelo.app.edit.LocalPageActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.Palette
import com.notivelo.app.ui.palette.DeepLink

/*
 * Links in a box that is not being edited (the drawn text, Blocks.kt `InlineText`): a tap on a link opens it (http, https and mailto in
 * the browser or mail app; a link into the app, `notivelo://` or the app's web address, and a page link open here), and a long-press
 * shows Open link, Copy link and, where you can edit, Edit link and Remove link (those open the box for editing at the link first). A
 * press anywhere else on the text is the box's as before (tap: edit there; long-press: select the box).
 */

/** The annotation on a linked run's text: its address. */
internal const val LINK_HREF = "nv-link"

/** The annotation on a page link's icon and title: the page id. */
internal const val LINK_PAGE = "nv-page-link"

/** A link under a press: an address ([href]) or a page link ([pageId]); [offset]: the character pressed. */
internal data class LinkHit(val href: String?, val pageId: String?, val offset: Int)

internal object NoteLinks {
    /** The link at [pos] (px in the text), or null when the press is not on a linked character. */
    fun at(text: AnnotatedString, layout: TextLayoutResult, pos: Offset): LinkHit? {
        if (text.isEmpty() || pos.y < 0f || pos.y > layout.size.height) return null
        val line = layout.getLineForVerticalPosition(pos.y)
        if (pos.x < layout.getLineLeft(line) || pos.x > layout.getLineRight(line)) return null
        val near = layout.getOffsetForPosition(pos)
        for (o in intArrayOf(near, near - 1)) {
            if (o < 0 || o >= text.length) continue
            if (!layout.getBoundingBox(o).contains(pos)) continue
            text.getStringAnnotations(LINK_HREF, o, o + 1).firstOrNull()?.let { return LinkHit(it.item, null, o) }
            text.getStringAnnotations(LINK_PAGE, o, o + 1).firstOrNull()?.let { return LinkHit(null, it.item, o) }
        }
        return null
    }

    /** The text has a link or a page link. */
    fun has(text: AnnotatedString): Boolean =
        text.hasStringAnnotations(LINK_HREF, 0, text.length) || text.hasStringAnnotations(LINK_PAGE, 0, text.length)

    /** A link into this app: the `notivelo` scheme, or the app's web address, with a path the app follows (ui/palette/DeepLink.kt). */
    fun inApp(href: String): Boolean {
        val u = try { Uri.parse(href) } catch (e: Exception) { return false }
        val scheme = u.scheme?.lowercase() ?: return false
        val ours = scheme == "notivelo" || ((scheme == "https" || scheme == "http") && u.host?.lowercase() == "app.notiveloapp.com")
        return ours && DeepLink.parse(href) != null
    }
}

/** The link menu of a box (opened by a long-press on a link): [x], [y] where it shows, [caretX], [caretY] the link, all px in the box. */
internal data class LinkMenu(val hit: LinkHit, val x: Float, val y: Float, val caretX: Float, val caretY: Float)

/** A drawn box's link menu and where the box is ([coords], set by the box), for the text inside it (PageScreen.kt `BoxView`). */
internal class NoteLinkHost(val boxId: String) {
    var coords: LayoutCoordinates? = null
    var menu by mutableStateOf<LinkMenu?>(null)
}

internal val LocalNoteLinkHost = staticCompositionLocalOf<NoteLinkHost?> { null }

/** Open [hit]: a page link or a link into the app here, an http(s) or mailto address outside the app. */
internal fun openNoteLink(context: Context, uri: UriHandler, actions: ShellActions, hit: LinkHit) {
    hit.pageId?.let { actions.openPage(it); return }
    val href = hit.href?.trim().orEmpty()
    if (href.isEmpty()) return
    if (NoteLinks.inApp(href)) {
        // The app's own activity follows it (MainActivity.onNewIntent, single task), switching workspace if it must.
        val sent = try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(href)).setPackage(context.packageName))
            true
        } catch (e: Exception) {
            false
        }
        if (sent) return
    }
    LinkEdit.openable(href)?.let { u -> runCatching { uri.openUri(u) } }
}

/**
 * Presses on the links of a drawn text ([text] as drawn, [layout] and [coords] its last layout and place): a tap opens the link, a
 * long-press opens the box's link menu. Presses that don't start on a link are left alone (the box takes them).
 */
@Composable
internal fun Modifier.noteLinkPresses(text: AnnotatedString, layout: () -> TextLayoutResult?, coords: () -> LayoutCoordinates?): Modifier {
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val actions = LocalPageActions.current
    val host by rememberUpdatedState(LocalNoteLinkHost.current)
    val open by rememberUpdatedState<(LinkHit) -> Unit>({ hit -> openNoteLink(context, uri, actions, hit) })
    if (!NoteLinks.has(text)) return this
    return pointerInput(text) {
        awaitEachGesture {
            val down = awaitFirstDown()
            val l = layout() ?: return@awaitEachGesture
            val hit = NoteLinks.at(text, l, down.position) ?: return@awaitEachGesture
            down.consume()
            var cancelled = false
            val up = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                waitForUpOrCancellation().also { if (it == null) cancelled = true }
            }
            if (up != null) {
                up.consume()
                open(hit)
                return@awaitEachGesture
            }
            if (cancelled) return@awaitEachGesture
            // A long-press: the box's link menu at the press.
            val h = host
            val c = coords()
            val bc = h?.coords
            if (h != null && c != null && bc != null && c.isAttached && bc.isAttached) {
                val at = bc.localPositionOf(c, down.position)
                val caret = bc.localPositionOf(c, l.getBoundingBox(hit.offset).center)
                h.menu = LinkMenu(hit, at.x, at.y, caret.x, caret.y)
            }
            // The rest of the press is the menu's.
            while (true) {
                val e = awaitPointerEvent()
                e.changes.forEach { it.consume() }
                if (e.changes.none { it.pressed }) break
            }
        }
    }
}

/** The link menu (LOOK.md 4.9 rows): Open link, Copy link; where the box can be edited, Edit link and Remove link. */
@Composable
internal fun LinkMenuCard(host: NoteLinkHost, menu: LinkMenu, p: Palette, editable: Boolean) {
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val actions = LocalPageActions.current
    val clipboard = LocalClipboardManager.current
    val href = menu.hit.href
    MenuCard(p, "link-menu") {
        MenuRow(stringResource(R.string.link_open), Ic.externalLink, p, null, false, true, "link-open") {
            host.menu = null
            openNoteLink(context, uri, actions, menu.hit)
        }
        if (href != null) {
            MenuRow(stringResource(R.string.link_copy), Ic.copy, p, null, false, true, "link-copy") {
                host.menu = null
                clipboard.setText(AnnotatedString(href))
            }
            if (editable) {
                MenuRow(stringResource(R.string.link_edit), Ic.pen, p, null, false, true, "link-edit") {
                    host.menu = null
                    EditorFocus.linkWhenOpened(remove = false)
                    actions.startEditing(host.boxId, menu.caretX, menu.caretY)
                }
                MenuRow(stringResource(R.string.link_remove), Ic.link2Off, p, null, true, true, "link-remove") {
                    host.menu = null
                    EditorFocus.linkWhenOpened(remove = true)
                    actions.startEditing(host.boxId, menu.caretX, menu.caretY)
                }
            }
        }
    }
}
