package com.notivelo.app.edit

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.platform.testTag
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.notivelo.app.data.NoActions
import com.notivelo.app.data.ShellActions
import com.notivelo.app.media.MediaKind
import com.notivelo.app.media.PickedFiles
import com.notivelo.app.ui.page.PageEnv
import com.notivelo.core.WorkspaceMember
import androidx.compose.runtime.LaunchedEffect
import com.notivelo.app.ui.page.PageComments
import com.notivelo.app.ui.page.LinkHit
import com.notivelo.app.ui.page.openNoteLink

/** What the page's boxes need to be edited: the box being edited and the names the menus offer. */
@Immutable
class EditContext(
    val editing: EditingBox? = null,
    val pages: List<PageChoice> = emptyList(),
    val people: List<WorkspaceMember> = emptyList(),
    /** Changes when the page changed under the editor (others' edits): the view reads its frame again. */
    val tick: Any? = null,
    /** The page's picture boxes and boxes (images phase B: drawn frameless; the image bar's Put back in text). */
    val pictures: Set<String> = emptySet(),
    val boxes: List<com.notivelo.core.PageBox> = emptyList(),
)

val LocalEditContext = staticCompositionLocalOf { EditContext() }

/** The shell's actions for the page (start and stop editing a box). */
val LocalPageActions = staticCompositionLocalOf<ShellActions> { NoActions }

/** The look scenes draw the editor as focused, without a window or keyboard, and the menu inline instead of in a popup. */
val LocalLookEdit = staticCompositionLocalOf { false }

/**
 * A box being edited: [BoxTextView] in Compose, and the `/`, `[[` and `@` menu as a popup at the caret
 * (a popup that does not take focus, so the keyboard stays with the box).
 */
@Composable
fun BoxEditor(editing: EditingBox, env: PageEnv, ec: EditContext, modifier: Modifier = Modifier) {
    val look = LocalLookEdit.current
    var menu by remember { mutableStateOf<MenuModel?>(null) }
    var view by remember { mutableStateOf<BoxTextView?>(null) }
    var bar by remember { mutableStateOf<BarSpec?>(null) }
    var link by remember { mutableStateOf<LinkRequest?>(null) }
    var emojiMenu by remember { mutableStateOf<EmojiMenuRequest?>(null) }
    var codeMenu by remember { mutableStateOf<CodeMenuRequest?>(null) }
    var taskTitle by remember { mutableStateOf<TaskTitleRequest?>(null) }
    var titleEdits by remember { mutableStateOf(0) }
    var grip by remember { mutableStateOf<GripSpec?>(null) }
    var altEdit by remember { mutableStateOf<Pair<Int, String>?>(null) }
    val uriHandler = LocalUriHandler.current
    val density = LocalDensity.current
    val pageActions = LocalPageActions.current
    // The tablet canvas's new box for a tap beside a picture (ImageBeside.kt); null on phones.
    val beside = com.notivelo.app.ui.page.LocalBesideImage.current
    // Images phase B: dragging pictures out, Float on page, Put back in text (ui/page/PictureBoxUi.kt).
    val pictureEdit = com.notivelo.app.ui.page.LocalPictureEdit.current
    val boxSelection = com.notivelo.app.ui.page.LocalBoxSelection.current
    // The page's boxes now (Tab out of this box goes to the next one in reading order).
    val ecNow by rememberUpdatedState(ec)
    val editingNow by rememberUpdatedState(editing)
    val content: @Composable (Int) -> Unit = { maxWidthPx ->
        AndroidView(
            factory = { ctx ->
                BoxTextView(ctx, editing.engine, env).also { v ->
                    v.onMenu = { menu = it }
                    v.floatingBar = env.phone
                    v.onBar = { bar = it }
                    v.onLinkEditor = { link = it }
                    v.onCodeLanguageMenu = { codeMenu = it }
                    v.onEmojiMenu = { emojiMenu = it }
                    v.onTaskTitle = { taskTitle = it; titleEdits++ }
                    v.onGrip = { grip = it }
                    v.onToggleTask = { id -> pageActions.toggleTask(id) }
                    v.onImageAlt = { pos, alt -> altEdit = pos to alt }
                    v.taskModel = pageActions.taskModel
                    v.onComment = { PageComments.startOnSelection() }
                    v.onOpenComment = { id -> PageComments.focus(id) }
                    v.onCreatePage = { title, done -> pageActions.createLinkedPage(title, done) }
                    // As a drawn box's links open (NoteLinks.kt): the app's own links (pages) in the app, the rest in the browser.
                    v.onOpenLink = { href -> openNoteLink(ctx, uriHandler, pageActions, LinkHit(href, null, 0)) }
                    v.onPageUndo = { redo -> if (redo) pageActions.redoPage() else pageActions.undoPage() }
                    v.onEdited = { pageActions.pageEdited() }
                    v.onSelection = { a, h -> pageActions.cursorMoved(editing.boxId, a, h) }
                    v.onPickMedia = { file -> pageActions.pickMedia(if (file) MediaKind.File else MediaKind.Image) }
                    // Tab the engine didn't use: the next (Shift: previous) box in reading order is edited (Mac audit #25).
                    v.onTabOut = { back ->
                        val boxes = (ecNow.tick as? com.notivelo.core.PageInfo)?.boxes.orEmpty()
                        com.notivelo.app.ui.page.BoxSelection.adjacent(boxes, editingNow.boxId, back)?.let { pageActions.startEditing(it) }
                    }
                    v.onOpenMedia = { src, name, mime -> pageActions.openMedia(src, name, mime) }
                    v.onPasteImage = { uri ->
                        val resolver = ctx.contentResolver
                        Thread {
                            val picked = PickedFiles.read(resolver, uri)
                            v.post { pageActions.uploadMedia(picked) }
                        }.start()
                    }
                    v.pages = ec.pages
                    v.people = ec.people
                    v.lookFocused = look
                    view = v
                    if (!look) {
                        v.post {
                            v.requestFocus()
                            // The tap was on a task's drawn title: the character under it in the drawn line (TitlePress).
                            val titlePress = if (editing.tapX >= 0f) TitlePress.take() else null
                            // A tap on a checklist item's box ticks it: no caret there, no keyboard.
                            if (editing.tapX >= 0f && v.checkboxTapAt(editing.tapX, editing.tapY)) return@post
                            // A tap on a task line goes where later taps go (`tapAt`): its title takes the keyboard with the
                            // caret at the tapped character, not the whole task line selected (BDD tasks.feature).
                            if (titlePress != null && v.focusTaskTitleAt(titlePress.first, titlePress.second)) return@post
                            if (editing.tapX >= 0f && v.taskTapAt(editing.tapX, editing.tapY)) return@post
                            if (editing.tapX >= 0f && v.placeCaretAt(editing.tapX, editing.tapY)) return@post
                            v.showKeyboard()
                        }
                    }
                }
            },
            update = { v ->
                v.onBesideImage = beside
                v.env = env
                com.notivelo.app.ui.page.wirePictures(v, pictureEdit, ec, env, pageActions, boxSelection)
                v.floatingBar = env.phone
                v.pages = ec.pages
                v.people = ec.people
                if (v.input.engine !== editing.engine) v.attach(editing.engine)
                v.refresh()
            },
            modifier = Modifier.fillMaxWidth(),
        )
        // A heading picked in the page outline: the caret goes to it (the view then scrolls it into sight).
        val jump = OutlineJump.pending
        val jv = view
        if (jump != null && jump.first == editing.boxId && jv != null && !look) {
            LaunchedEffect(jump, jv) {
                OutlineJump.pending = null
                jv.post { jv.caretToHeading(jump.second) }
            }
        }
        // The block grip beside the caret's block (tablets): drag to move the block or the picked lines, here or into another box.
        val gs = grip
        val gv = view
        if (gs != null && gv != null && !look && !env.phone) BlockGrip(gv, gs, editing.boxId, env, pageActions)
        // A picture's "Alt text…" (Mac audit 61): the text screen readers read, saved with the editor's setImageAlt.
        val ae = altEdit
        if (ae != null && !look) {
            ImageAltDialog(ae.second, onClose = { altEdit = null }) { text ->
                altEdit = null
                val args = org.json.JSONObject().put("alt", text).put("pos", ae.first).toString()
                view?.runFormat("setImageAlt", args)
            }
        }
        // A task line's title being typed: a field over the line (the web's TaskRef title input).
        val tt = taskTitle
        if (tt != null && !look) {
            TaskTitleField(tt, env.body, env.palette.text, env.palette.accent, { t -> view?.setTaskTitle(t); titleEdits++ }, { k -> view?.taskTitleKey(k) })
        }
        // The task list catches up with titles typed here (and task lines made here) after a pause.
        if (titleEdits > 0) {
            LaunchedEffect(titleEdits) {
                kotlinx.coroutines.delay(1500)
                pageActions.reloadTasks()
            }
        }
        // The floating formatting bar (phones): a popup that does not take focus either, so the selection and the keyboard stay.
        val lookBar = if (look && env.phone) lookBar(editing, env, maxWidthPx, density.density, LocalConfiguration.current.screenWidthDp.toFloat()) else null
        val b = if (look) lookBar else bar
        if (b != null) {
            val maxW = LocalConfiguration.current.screenWidthDp - 16f
            val rows = FloatingBar.rows(maxW)
            val card: @Composable (Modifier) -> Unit = { mod ->
                FloatingBarCard(b.active, rows, b.widthDp, env.palette, { n, a -> view?.runFormat(n, a) }, { view?.openLinkEditor() }, mod, onComment = { PageComments.startOnSelection() })
            }
            if (look) {
                card(
                    Modifier.layout { measurable, _ ->
                        val pl = measurable.measure(Constraints())
                        layout(0, 0) { pl.place(b.place.x, b.place.y) }
                    },
                )
            } else {
                Popup(
                    popupPositionProvider = object : PopupPositionProvider {
                        override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset =
                            IntOffset(anchorBounds.left + b.place.x, anchorBounds.top + b.place.y)
                    },
                    properties = PopupProperties(focusable = false),
                ) { card(Modifier) }
            }
        }
        // The link editor: a focusable popup (its fields take the keyboard) under the selection, flipped above when there is no room.
        val lr = link
        if (lr != null && !look) {
            val screenDp = LocalConfiguration.current.screenWidthDp.toFloat()
            val gap = with(density) { 8.dp.roundToPx() }
            val margin = with(density) { 8.dp.roundToPx() }
            Popup(
                popupPositionProvider = object : PopupPositionProvider {
                    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
                        val x = (anchorBounds.left + lr.x).coerceIn(margin, maxOf(margin, windowSize.width - margin - popupContentSize.width))
                        val below = anchorBounds.top + lr.below + gap
                        val y = if (below + popupContentSize.height <= windowSize.height - margin) below else maxOf(margin, anchorBounds.top + lr.top - gap - popupContentSize.height)
                        return IntOffset(x, y)
                    }
                },
                onDismissRequest = { view?.cancelLinkEditor() ?: run { link = null } },
                properties = PopupProperties(focusable = true),
            ) {
                LinkEditorCard(
                    lr.prefill, LinkEdit.width(screenDp), env.phone, env.palette,
                    onApply = { t, h -> view?.applyLink(t, h) },
                    onRemove = { view?.removeLink() },
                    onOpen = { h -> view?.onOpenLink?.invoke(h) },
                    onCancel = { view?.cancelLinkEditor() ?: run { link = null } },
                )
            }
        }
        // Phones: the Table button over the box's top right while the caret is in a table, its menu under it (not focusable).
        val table = EditorFocus.table
        var tableOpen by remember { mutableStateOf(false) }
        if (table == null) tableOpen = false
        if (table != null && TableTools.phoneButton(env.phone, table, look)) {
            val m = with(density) { 8.dp.roundToPx() }
            Popup(
                popupPositionProvider = object : PopupPositionProvider {
                    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
                        val x = (anchorBounds.right - popupContentSize.width).coerceIn(m, maxOf(m, windowSize.width - m - popupContentSize.width))
                        val y = (anchorBounds.top - with(density) { 34.dp.roundToPx() }).coerceAtLeast(m)
                        return IntOffset(x, y)
                    }
                },
                onDismissRequest = { tableOpen = false },
                properties = PopupProperties(focusable = false),
            ) {
                PhoneTableButton(table, tableOpen, env.palette, { tableOpen = !tableOpen }) { id ->
                    tableOpen = false
                    EditorFocus.run(id)
                }
            }
        }
        // The code language menu (a tap on a code block's header): under the header, not focusable (the keyboard stays with the box).
        val cm = codeMenu
        if (cm != null && !look) {
            Popup(
                popupPositionProvider = object : PopupPositionProvider {
                    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
                        val m = with(density) { 8.dp.roundToPx() }
                        val x = (anchorBounds.left + cm.x).coerceIn(m, maxOf(m, windowSize.width - m - popupContentSize.width))
                        val y = (anchorBounds.top + cm.y).coerceIn(m, maxOf(m, windowSize.height - m - popupContentSize.height))
                        return IntOffset(x, y)
                    }
                },
                onDismissRequest = { codeMenu = null },
                properties = PopupProperties(focusable = false),
            ) {
                CodeLanguageMenu(cm.current, cm.languages, env.palette, 220.dp) { id -> view?.pickCodeLanguage(id) }
            }
        }
        val em = emojiMenu
        if (em != null && !look) {
            Popup(
                popupPositionProvider = object : PopupPositionProvider {
                    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
                        val m = with(density) { 8.dp.roundToPx() }
                        val x = (anchorBounds.left + em.x).coerceIn(m, maxOf(m, windowSize.width - m - popupContentSize.width))
                        val y = (anchorBounds.top + em.y).coerceIn(m, maxOf(m, windowSize.height - m - popupContentSize.height))
                        return IntOffset(x, y)
                    }
                },
                onDismissRequest = { emojiMenu = null },
                properties = PopupProperties(focusable = false),
            ) {
                EmojiMenu(em.current, env.palette) { e -> view?.pickCalloutEmoji(e) }
            }
        }
        // The look scenes have no window to post to: the menu is worked out here, from the width the box got.
        val m = if (look) lookMenu(editing, env, ec, maxWidthPx, density.density) else menu
        if (m != null) {
            val gap = with(density) { 6.dp.roundToPx() }
            val margin = with(density) { 8.dp.roundToPx() }
            val card: @Composable (Modifier) -> Unit = { mod -> SuggestionMenu(m, env.palette, { i -> view?.pickRow(i) }, mod) }
            if (look) {
                // Relative to the box (no window to ask for its place): below the caret line, not clamped to the screen.
                card(
                    Modifier.layout { measurable, _ ->
                        val pl = measurable.measure(Constraints())
                        val at = MenuPlacement.place(0, 0, m, pl.width, pl.height, Int.MAX_VALUE / 2, gap, margin)
                        layout(0, 0) { pl.place(at.x, at.y) }
                    },
                )
            } else {
                Popup(
                    popupPositionProvider = object : PopupPositionProvider {
                        override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset =
                            MenuPlacement.place(anchorBounds.left, anchorBounds.top, m, popupContentSize.width, popupContentSize.height, windowSize.width, gap, margin)
                    },
                    properties = PopupProperties(focusable = false),
                ) { card(Modifier) }
            }
        }
    }
    if (look) {
        BoxWithConstraints(modifier) { content(constraints.maxWidth) }
    } else {
        Box(modifier) { content(0) }
    }
}

/** The bar for the look scenes: over the selection from the layout the view makes, as `iphone/edit-selection.png` (room above). */
private fun lookBar(editing: EditingBox, env: PageEnv, widthPx: Int, density: Float, screenDp: Float): BarSpec? {
    val r = editing.engine.render()
    val sel = r.view.selection
    val from = minOf(sel.anchor, sel.head).toInt()
    val to = maxOf(sel.anchor, sel.head).toInt()
    if (from == to || r.active.inCode) return null
    val padX = 11f * density
    val padY = 7f * density
    val g = BoxLayoutBuilder.build(r, env, density, maxOf(1, widthPx - (2 * padX).toInt()))
    val a = g.caretRect(from)
    val z = g.caretRect(to)
    val maxW = screenDp - 16f
    val (bw, bh) = FloatingBar.size(FloatingBar.rows(maxW), maxW)
    val place = FloatingBar.place(
        minOf(a.left, z.left) + padX, a.top + padY, maxOf(a.left, z.left) + padX, z.bottom + padY, bw * density, bh * density,
        0f, 100000f, screenDp * density, 0f, 8f * density, 8f * density, 28f * density,
    )
    return BarSpec(place, r.active, bw)
}

/** The menu for the look scenes: the caret's place from the same layout the view makes, room above (as the reference, which has the box near the page end). */
private fun lookMenu(editing: EditingBox, env: PageEnv, ec: EditContext, widthPx: Int, density: Float): MenuModel? {
    val r = editing.engine.render()
    val s = r.suggestion ?: return null
    val padX = 11f * density
    val padY = 7f * density
    val g = BoxLayoutBuilder.build(r, env, density, maxOf(1, widthPx - (2 * padX).toInt()))
    val caret = g.caretRect(minOf(s.viewFrom.toInt(), r.view.text.length))
    return Suggestions.model(s, ec.pages, ec.people, 0, caret.left + padX, caret.top + padY, caret.bottom + padY, 100000f, 0f)
}

/** The picture's alt text: a field prefilled with what it has, Save writes it (empty takes it off). */
@Composable
private fun ImageAltDialog(current: String, onClose: () -> Unit, onSave: (String) -> Unit) {
    var text by remember(current) { mutableStateOf(current) }
    com.notivelo.app.ui.settings.SettingsDialog(
        title = androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.imageAlt_title),
        description = androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.imageAlt_hint),
        onClose = onClose,
        footer = {
            com.notivelo.app.ui.settings.SettingsButton("Cancel", onClose)
            Box(Modifier.padding(start = 8.dp))
            com.notivelo.app.ui.settings.SettingsButton(
                androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.common_save), { onSave(text.trim()) },
                kind = com.notivelo.app.ui.settings.ButtonKind.Primary,
                modifier = Modifier.testTag("image-alt-save"),
            )
        },
    ) {
        com.notivelo.app.ui.settings.SettingsField(
            androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.imageAlt_placeholder), text, { text = it },
            ime = androidx.compose.ui.text.input.ImeAction.Done, onDone = { onSave(text.trim()) },
            modifier = Modifier.testTag("image-alt-field"),
        )
    }
}
