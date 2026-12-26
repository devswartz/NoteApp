package com.notivelo.app.edit

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.text.InputType
import android.text.Layout
import android.text.TextPaint
import android.text.TextUtils
import android.view.ActionMode
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.CursorAnchorInfo
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.ExtractedText
import android.view.inputmethod.ExtractedTextRequest
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import com.notivelo.app.ui.page.PageEnv
import com.notivelo.core.SuggestionTrigger
import com.notivelo.core.ViewRender
import com.notivelo.core.WorkspaceMember
import java.text.BreakIterator
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import com.notivelo.app.ui.page.CommentQuote
import com.notivelo.app.ui.page.ImageBeside

/**
 * One text box of a live page, editable (EDITOR.md 10.5): the engine's frame (`view_render`) laid out with
 * `StaticLayout` per line ([BoxLayoutBuilder]) and drawn by this view with the same metrics the read-only blocks use,
 * plus caret, selection and handles. It owns no text: the IME talks to [BoxInput] through [BoxInputConnection], taps and
 * keys go to the engine, and the picture is read back from the engine after each call (`revision` moved: repaint,
 * `text_revision` moved: lay out again).
 */
class BoxTextView(context: Context, engine: TextEngine, env: PageEnv) : View(context) {
    var env: PageEnv = env
        set(value) {
            if (field !== value) {
                field = value
                builtEnv = null
                requestLayout()
                invalidate()
            }
        }

    var input: BoxInput = BoxInput(engine)
        private set

    /** Pages and people the `[[` and `@` menus offer. */
    var pages: List<PageChoice> = emptyList()
    var people: List<WorkspaceMember> = emptyList()

    /** Undo (false) or redo (true) asked from the keyboard or the text menu: the host runs the page's undo, one stack (the engine's own undo is text only). */
    var onPageUndo: ((redo: Boolean) -> Unit)? = null

    /** The box's text changed (typing, paste, someone else's edit): the host reads the undo state again. */
    var onEdited: (() -> Unit)? = null

    /** The selection (view offsets: anchor, head) changed or the text moved under it: for the others' screens. */
    var onSelection: ((Int, Int) -> Unit)? = null

    /** The menu opened, changed or closed (null): the host shows the popup. */
    var onMenu: ((MenuModel?) -> Unit)? = null

    /** The slash menu's Image (false) or File attachment (true) was picked: the host opens the system picker. */
    var onPickMedia: ((file: Boolean) -> Unit)? = null

    /** Tab (or Shift+Tab, `back`) the engine didn't use: the host moves to the next box in reading order. */
    var onTabOut: ((back: Boolean) -> Unit)? = null

    /** A file card was tapped: the host downloads and opens it (url, name, mime). */
    var onOpenMedia: ((String, String, String) -> Unit)? = null

    /** An image was pasted from the clipboard (a content Uri): the host uploads it. */
    var onPasteImage: ((android.net.Uri) -> Unit)? = null

    /** Phones: the floating formatting bar over a selection is wanted; the host shows it from [onBar]. */
    var floatingBar = false

    /** The bar's place and active state, or null when it is not shown (no selection, code block, focus lost). */
    var onBar: ((BarSpec?) -> Unit)? = null

    /** The link editor was asked for (Ctrl+K, the bar's or the ribbon's Link): the host shows it; null closes it. */
    var onLinkEditor: ((LinkRequest?) -> Unit)? = null

    /** Open link in the link editor: the host opens the address. */
    var onOpenLink: ((String) -> Unit)? = null

    /** A task line's title has the keyboard: the host puts a field over it (null: none has). */
    var onTaskTitle: ((TaskTitleRequest?) -> Unit)? = null

    /** Comment on the selection (the selection menu's Comment, tablets; phones have it on the floating bar). */
    var onComment: (() -> Unit)? = null

    /** `[[` › Create "title": the host makes the page and calls back with its id. */
    var onCreatePage: ((String, (String) -> Unit) -> Unit)? = null

    /** A tap on commented text: the host shows its thread. */
    var onOpenComment: ((String) -> Unit)? = null

    /** A tap on a task line's circle: the host ticks the task (`setTaskDone`). */
    var onToggleTask: ((String) -> Unit)? = null

    /** "Alt text…" on a selected picture (its position and current alt text): the host asks for the text, then runs `setImageAlt`. */
    var onImageAlt: ((pos: Int, alt: String) -> Unit)? = null

    /** A tap in the blank band well right of a top-level picture (ui/page/ImageBeside.kt): the tablet canvas makes a new box there
     *  (view px: the tap's x, the picture's top). Null where boxes stack (phones): such a tap puts the caret after the picture. */
    var onBesideImage: ((x: Float, pictureTop: Float) -> Unit)? = null

    /** Images phase B (docs/design/images.md; the host wires these, ui/page/PictureBoxUi.kt). This box is a picture box. */
    var pictureBox: Boolean = false
    /** A top-level picture dragged out of this box and let go (null: pictures do not drag, phones). */
    var onPictureDrop: ((PictureDrop) -> Unit)? = null
    /** A picture box's picture dragged: the box follows the finger (px moved; 0, 0 ends the preview). */
    var onPictureMove: ((dx: Float, dy: Float) -> Unit)? = null
    /** The image bar's "Float on page" (null: not offered): the picture's index, its top-left in view px, its width in px. */
    var onPictureFloat: ((index: Int, left: Float, top: Float, width: Float) -> Unit)? = null
    /** The image bar's "Put back in text" on a picture box's picture (null: not offered). */
    var onPicturePutBack: ((index: Int) -> Unit)? = null
    /** Escape on a selected picture: its box is selected (null: Escape as before). */
    var onPictureEscape: (() -> Unit)? = null
    /** The picture of a picture box was deleted and nothing is left: the box goes. */
    var onPictureEmptied: (() -> Unit)? = null

    /** The task model (data/TaskModelOps.kt): Ctrl+X/C/V over task lines use the task clipboard; null or off: the text clipboard. */
    var taskModel: com.notivelo.app.data.TaskModelActions? = null

    /** Spelling (Spelling.kt): the system checker's flagged words in this box, for the text revision they were checked at. */
    private var speller: BoxSpellChecker? = null
    private var spellIssues: List<SpellIssue> = emptyList()

    /** Titles typed here that the task list has not caught up with yet (task id to title). */
    private val localTitles = HashMap<String, String>()
    private var taskTitleSig: String? = null
    /** While a tap on a task title focuses it: the task and the tap's x (view px), where the title field's caret starts. */
    private var titleTap: Pair<String, Float>? = null
    /** While the editor's first tap focuses a task title (TitlePress): the task and the caret's character offset in it. */
    private var titleCaret: Pair<String, Int>? = null

    private var barShown: BarSpec? = null
    private var barSig = ""

    private var unlistenMedia: (() -> Unit)? = null
    private val bitmapPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

    /** Draw as focused (caret, handles) without the keyboard: the look scenes. */
    var lookFocused: Boolean = false
        set(value) {
            field = value
            invalidate()
        }

    private val d = resources.displayMetrics.density
    private val padX = 11f * d
    private val padY = 7f * d
    private var geometry: BoxGeometry? = null
    private var builtRevision: ULong? = null
    private var builtWidth = -1
    private var builtEnv: PageEnv? = null

    /** The hidden completed tasks the engine was told last (null: not told yet). */
    private var toldHidden: List<String>? = null

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG)

    // Caret blink and handle drag.
    private var caretOn = true
    private val blink = object : Runnable {
        override fun run() {
            caretOn = !caretOn
            invalidate()
            postDelayed(this, 530)
        }
    }
    private var dragging = 0 // 0 none, 1 start handle, 2 end handle
    private var dragFixed = 0
    private var actionMode: ActionMode? = null
    private var menuHighlight = 0
    private var menuKey = ""
    private var menuShown: MenuModel? = null
    private var connection: BoxInputConnection? = null
    private var cursorUpdates = 0
    private var extractedRequest: ExtractedTextRequest? = null
    private var lastMenuSig = ""

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        isLongClickable = false
        wire(input)
    }

    private val gestures = GestureDetector(
        context,
        object : GestureDetector.SimpleOnGestureListener() {
            override fun onDown(e: MotionEvent): Boolean = true
            override fun onSingleTapUp(e: MotionEvent): Boolean {
                tapAt(e.x, e.y)
                return true
            }

            override fun onDoubleTap(e: MotionEvent): Boolean {
                selectWordAt(e.x, e.y)
                return true
            }

            override fun onLongPress(e: MotionEvent) {
                if (!selectLinkAt(e.x, e.y)) selectWordAt(e.x, e.y)
            }
        },
    )

    private fun wire(i: BoxInput) {
        i.onChanged = { prev, next, fromIme -> changed(prev, next, fromIme) }
    }

    /** Hand the view another engine (a different box). */
    fun attach(engine: TextEngine) {
        input = BoxInput(engine)
        wire(input)
        builtRevision = null
        toldHidden = null
        spellIssues = emptyList()
        checkSpelling()
        requestLayout()
        invalidate()
        syncIme()
    }

    /** Someone else changed the page, or the host wants a repaint: read the engine's frame again. */
    fun refresh() {
        input.refresh(false)
    }

    // Layout and drawing ------------------------------------------------------------------------------------------------

    private fun ensureGeometry(contentWidth: Int): BoxGeometry {
        val r = input.render
        val g = geometry
        if (g != null && builtRevision == r.textRevision && builtWidth == contentWidth && builtEnv === env) return g
        // "Show completed tasks" off for this page: completed task lines are hidden here as in a box that isn't being edited,
        // and the engine is told which, so Tab, Backspace and line moves pass over them (as on the web and the other apps).
        val hide = if (env.hideDone) HiddenLines.of(r.view.lines) { env.tasks[it]?.done } else null
        val hiddenTasks = hide?.tasks ?: emptyList()
        if (hiddenTasks != toldHidden) {
            toldHidden = hiddenTasks
            input.engine.setHiddenTasks(hiddenTasks)
        }
        val built = BoxLayoutBuilder.build(r, env, d, contentWidth, hide?.hidden)
        geometry = built
        builtRevision = r.textRevision
        builtWidth = contentWidth
        builtEnv = env
        return built
    }

    private fun contentWidth(): Int = max(1, width - (2 * padX).roundToInt())

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val g = ensureGeometry(max(1, w - (2 * padX).roundToInt()))
        setMeasuredDimension(w, (g.height + 2 * padY).roundToInt())
    }

    private fun geo(): BoxGeometry = ensureGeometry(contentWidth())

    private fun px(c: Color) = c.toArgb()

    override fun onDraw(canvas: Canvas) {
        val g = geo()
        val p = env.palette
        val r = input.render
        canvas.save()
        canvas.translate(padX, padY)
        val w = (width - 2 * padX)

        // Block boxes behind the text.
        for (b in g.blocks) drawBlock(canvas, b, g, w)

        // Selection under the text.
        val sel = r.view.selection
        val a = min(sel.anchor.toInt(), sel.head.toInt())
        val z = max(sel.anchor.toInt(), sel.head.toInt())
        if (z > a) {
            fill.style = Paint.Style.FILL
            fill.color = px(p.accent.copy(alpha = 0.22f))
            canvas.drawPath(g.selectionPath(a, z, 6f * d), fill)
        }
        drawPicks(canvas, g)

        for (l in g.lines) if (!l.hidden) drawLine(canvas, l, g)
        dropLineY?.let { y ->
            fill.style = Paint.Style.FILL
            fill.color = px(p.accent)
            canvas.drawRect(0f, y - d, w, y + d, fill)
        }
        drawPictureGhost(canvas)
        drawSpelling(canvas, g, a == z && input.composing, z)

        if (r.view.text.isEmpty() && g.lines.isNotEmpty()) {
            textPaint.reset()
            textPaint.isAntiAlias = true
            textPaint.textSize = env.body * d
            textPaint.color = px(p.textPlaceholder)
            val l = g.lines[0]
            canvas.drawText("Type '/' for commands…", l.x, l.top + (l.rowHeight - (textPaint.descent() - textPaint.ascent())) / 2f - textPaint.ascent(), textPaint)
        }

        // Remote carets.
        for (c in r.remoteCursors) {
            val rc = g.caretRect(min(c.head.toInt(), r.view.text.length))
            fill.color = remoteColor(c.userId)
            canvas.drawRect(rc.left - d, rc.top, rc.left + d, rc.bottom, fill)
        }

        val active = isFocused || lookFocused
        if (active) {
            if (a == z && (caretOn || lookFocused)) {
                val cr = g.caretRect(z)
                fill.style = Paint.Style.FILL
                fill.color = px(p.accent)
                canvas.drawRect(cr.left - 0.75f * d, cr.top + 2f * d, cr.left + 0.75f * d, cr.bottom - 2f * d, fill)
            }
            val imgLine = selectedImageLine()
            if (imgLine != null) drawImageHandle(canvas, imgLine) else if (z > a) drawHandles(canvas, g, a, z)
        }
        canvas.restore()
    }

    private fun remoteColor(userId: String): Int {
        val palette = intArrayOf(0xFFEF4444.toInt(), 0xFF10B981.toInt(), 0xFFF59E0B.toInt(), 0xFF8B5CF6.toInt(), 0xFFEC4899.toInt(), 0xFF06B6D4.toInt())
        return palette[(userId.hashCode() and 0x7fffffff) % palette.size]
    }

    private fun drawBlock(c: Canvas, b: BlockBox, g: BoxGeometry, w: Float) {
        val p = env.palette
        when (b.kind) {
            BlockKind.Quote -> {
                fill.style = Paint.Style.FILL
                fill.color = px(p.borderStrong)
                c.drawRect(0f, b.top, 3f * d, b.bottom, fill)
            }
            BlockKind.Callout, BlockKind.Code, BlockKind.Table -> {
                val radius = if (b.kind == BlockKind.Table) 0f else 8f * d
                val rect = RectF(0.5f * d, b.top + 0.5f * d, w - 0.5f * d, b.bottom - 0.5f * d)
                if (b.kind != BlockKind.Table) {
                    fill.style = Paint.Style.FILL
                    fill.color = px(p.bgSubtle)
                    c.drawRoundRect(rect, radius, radius, fill)
                }
                stroke.strokeWidth = d
                stroke.color = px(p.border)
                c.drawRoundRect(rect, radius, radius, stroke)
                textPaint.reset()
                textPaint.isAntiAlias = true
                if (b.kind == BlockKind.Callout) {
                    textPaint.textSize = 19f * d
                    val cx = 13f * d + 14f * d
                    val cy = b.top + 13f * d + 14f * d
                    textPaint.textAlign = Paint.Align.CENTER
                    c.drawText(calloutEmojiOf(b, g), cx, cy - (textPaint.ascent() + textPaint.descent()) / 2f, textPaint)
                } else if (b.kind == BlockKind.Code) {
                    textPaint.textSize = 12f * d
                    textPaint.color = px(p.text2)
                    val base = b.top + 9f * d - textPaint.ascent() + (12f * 1.3f * d - (textPaint.descent() - textPaint.ascent())) / 2f
                    c.drawText(codeHeaderLabel(b, g), 14f * d, base, textPaint)
                    textPaint.textAlign = Paint.Align.RIGHT
                    c.drawText("Copy", w - 14f * d, base, textPaint)
                }
            }
            else -> {}
        }
    }

    /**
     * Task model marks on a task line: picked for the note's bar (the accent wash and a 3 dp bar on the left, `.task-ref.is-picked`);
     * cut (faded to 45 % with a dashed outline until pasted, `.task-ref.is-cut`; the caller restores the canvas after the line).
     */
    private fun drawTaskMarks(c: Canvas, l: LineBox) {
        val id = l.line.taskId ?: return
        val p = env.palette
        val rect = RectF(l.x - 4f * d, l.top + 1f * d, width - 2 * padX, l.top + l.height - 1f * d)
        if (id in env.picked) {
            fill.style = Paint.Style.FILL
            fill.color = px(p.accentSoft)
            c.drawRoundRect(rect, 6f * d, 6f * d, fill)
            fill.color = px(p.accent)
            c.drawRect(rect.left, rect.top, rect.left + 3f * d, rect.bottom, fill)
        }
        if (id in env.cut) {
            stroke.strokeWidth = 1.5f * d
            stroke.color = px(p.textMuted)
            stroke.pathEffect = android.graphics.DashPathEffect(floatArrayOf(4f * d, 3f * d), 0f)
            c.drawRoundRect(rect, 6f * d, 6f * d, stroke)
            stroke.pathEffect = null
            c.saveLayerAlpha(rect.left - 2f * d, rect.top - 2f * d, rect.right + 2f * d, rect.bottom + 2f * d, (0.45f * 255).toInt())
        }
    }

    /** Run a task-model edit on this box's engine (the line menu's Make checklist item, Add subtask) and redraw. */
    fun engineEdit(work: (TextEngine) -> Unit) {
        if (input.composing) input.engine.finishComposition()
        work(input.engine)
        input.refresh(false)
        onEdited?.invoke()
        invalidate()
    }

    /** Ctrl+X / Ctrl+C over task lines on a task-model server: the task clipboard (a cut leaves the lines, faded, until a paste). */
    private fun clipTaskLines(cut: Boolean): Boolean {
        val tm = taskModel ?: return false
        if (!env.taskModel) return false
        val ids = input.engine.selectedTaskIds()
        if (ids.isEmpty()) return false
        if (!tm.clip(if (cut) com.notivelo.core.TaskClipOp.CUT else com.notivelo.core.TaskClipOp.COPY, ids, env.pageId, input.engine.selectionJson())) return false
        // The selected text around the task lines is cut now (it is on the task clipboard), or the paste would double it.
        if (cut) engineEdit { it.cutAroundTasks() }
        return true
    }

    /**
     * Ctrl+V of a task clipboard: the text around the tasks goes in at the caret, then the server moves (a cut) or copies the tasks there
     * and the live page brings their lines; "Copy link" pastes chips. False: not a task clipboard.
     */
    internal fun pasteTaskClip(): Boolean {
        val tm = taskModel ?: return false
        if (!env.taskModel) return false
        val clip = tm.readClip() ?: return false
        if (input.composing) input.engine.finishComposition()
        if (clip.op != com.notivelo.core.TaskClipOp.LINK && clip.fragmentWithoutTasks.isNotEmpty()) input.engine.pasteFragmentJson(clip.fragmentWithoutTasks)
        val to = input.engine.taskPlace() ?: com.notivelo.core.TaskPlace()
        if (to.parentTaskId == null && to.pageId == null) to.pageId = env.pageId
        tm.paste(clip, to) { ids -> input.engine.insertTaskLinks(ids); input.refresh(false); onEdited?.invoke() }
        input.refresh(false)
        onEdited?.invoke()
        return true
    }

    private fun drawLine(c: Canvas, l: LineBox, g: BoxGeometry) {
        val p = env.palette
        val lay = l.layout
        if (lay != null) {
            c.save()
            c.translate(l.x, l.top)
            lay.draw(c)
            c.restore()
            drawMarker(c, l, lay)
            if (l.line.kind == "detailsSummary") drawToggle(c, l, g)
            return
        }
        textPaint.reset()
        textPaint.isAntiAlias = true
        textPaint.textSize = env.body * d
        when (l.line.kind) {
            "horizontalRule" -> {
                fill.style = Paint.Style.FILL
                fill.color = px(p.border)
                c.drawRect(0f, l.top + 22.4f * d, width - 2 * padX, l.top + 23.4f * d, fill)
            }
            "taskRef" -> {
                val task = l.line.taskId?.let { env.tasks[it] }
                val cx = l.x + 9f * d + 3f * d
                val cy = l.top + l.height / 2f
                drawTaskMarks(c, l)
                stroke.strokeWidth = 1.6f * d
                stroke.color = px(p.textMuted)
                if (task?.done == true) {
                    fill.style = Paint.Style.FILL
                    fill.color = px(p.success)
                    c.drawCircle(cx, cy, 9f * d, fill)
                } else {
                    c.drawCircle(cx, cy, 8.2f * d, stroke)
                }
                textPaint.color = px(if (task?.done == true) p.textMuted else p.text)
                textPaint.isStrikeThruText = task?.done == true
                // The title being typed is in the field over the line (BoxEditor), not drawn twice.
                val id = l.line.taskId
                if (id == null || id != input.render.focusTaskId) {
                    val title = TaskLines.title(id?.let { localTitles[it] }, task)
                    if (title.isEmpty()) textPaint.color = px(p.textMuted)
                    c.drawText(title.ifEmpty { "Task" }, l.x + 36f * d, cy - (textPaint.ascent() + textPaint.descent()) / 2f, textPaint)
                }
                if (l.line.taskId in env.cut) c.restore()
            }
            "fileAttachment" -> {
                val rect = RectF(l.x, l.top + 0.5f * d, width - 2 * padX, l.top + l.height - 0.5f * d)
                fill.style = Paint.Style.FILL
                fill.color = px(p.bg)
                c.drawRoundRect(rect, 8f * d, 8f * d, fill)
                stroke.strokeWidth = d
                stroke.color = px(p.border)
                c.drawRoundRect(rect, 8f * d, 8f * d, stroke)
                textPaint.color = px(p.text)
                textPaint.typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
                val name = BoxLayoutBuilder.jsonField(l.line.attrsJson ?: "", "name") ?: "File"
                c.drawText(name, l.x + 55f * d, l.top + l.height / 2f - (textPaint.ascent() + textPaint.descent()) / 2f, textPaint)
            }
            else -> {
                val json = l.line.attrsJson ?: ""
                val media = env.media
                val img = media?.peek(BoxLayoutBuilder.jsonField(json, "src").orEmpty())
                if (img != null) {
                    // The picture at its size (the web's `img`: radius 8), as the layout sized the line.
                    val size = com.notivelo.app.media.MediaSizing.imageSize(
                        BoxLayoutBuilder.jsonNumber(json, "width"), BoxLayoutBuilder.jsonNumber(json, "height"), img.naturalW, img.naturalH, l.width / d,
                    )
                    val rw = resizing?.takeIf { it.line == l.index }?.widthDp
                    val shown = if (rw != null) ImageResize.size(rw, img.naturalW, img.naturalH) else size
                    val rect = RectF(l.x, l.top, l.x + shown.first * d, l.top + shown.second * d)
                    c.save()
                    val clip = Path()
                    clip.addRoundRect(rect, 8f * d, 8f * d, Path.Direction.CW)
                    c.clipPath(clip)
                    c.drawBitmap(img.bitmap, null, rect, bitmapPaint)
                    c.restore()
                } else {
                    val alt = BoxLayoutBuilder.jsonField(json, "alt").orEmpty().ifEmpty { "Image" }
                    if (media != null) {
                        val rect = RectF(l.x, l.top + 0.5f * d, l.x + 320f * d, l.top + l.height - 0.5f * d)
                        rect.right = min(rect.right, width - 2 * padX)
                        fill.style = Paint.Style.FILL
                        fill.color = px(p.bgSubtle)
                        c.drawRoundRect(rect, 8f * d, 8f * d, fill)
                        stroke.strokeWidth = d
                        stroke.color = px(p.border)
                        c.drawRoundRect(rect, 8f * d, 8f * d, stroke)
                        textPaint.color = px(p.textMuted)
                        c.drawText(alt, rect.left + 12f * d, rect.centerY() - (textPaint.ascent() + textPaint.descent()) / 2f, textPaint)
                    } else {
                        textPaint.color = px(p.textMuted)
                        c.drawText(alt, l.x + 22f * d, l.top + l.height / 2f - (textPaint.ascent() + textPaint.descent()) / 2f, textPaint)
                    }
                }
            }
        }
    }

    private fun drawToggle(c: Canvas, l: LineBox, g: BoxGeometry) {
        val p = env.palette
        val open = g.lines.getOrNull(l.index + 1)?.line?.containers?.contains("detailsContent") == true
        val cy = l.top + l.rowHeight / 2f
        val path = Path()
        if (open) {
            path.moveTo(l.x - 19.5f * d, cy - 1.5f * d)
            path.lineTo(l.x - 10.5f * d, cy - 1.5f * d)
            path.lineTo(l.x - 15f * d, cy + 4.5f * d)
        } else {
            path.moveTo(l.x - 17f * d, cy - 4.5f * d)
            path.lineTo(l.x - 17f * d, cy + 4.5f * d)
            path.lineTo(l.x - 11f * d, cy)
        }
        path.close()
        fill.style = Paint.Style.FILL
        fill.color = px(p.textMuted)
        c.drawPath(path, fill)
    }

    private fun drawMarker(c: Canvas, l: LineBox, lay: Layout) {
        val p = env.palette
        val cy = l.top + l.rowHeight / 2f
        when (l.marker) {
            MarkerKind.Bullet -> {
                val cx = l.markerX + 13.1f * d
                val y = cy + 0.5f * d
                val r = 2.75f * d
                when (l.markerDepth % 3) {
                    0 -> {
                        fill.style = Paint.Style.FILL
                        fill.color = px(p.text)
                        c.drawCircle(cx, y, r, fill)
                    }
                    1 -> {
                        stroke.strokeWidth = d
                        stroke.color = px(p.text)
                        c.drawCircle(cx, y, r - 0.5f * d, stroke)
                    }
                    else -> {
                        fill.style = Paint.Style.FILL
                        fill.color = px(p.text)
                        c.drawRect(cx - r + 0.25f * d, y - r + 0.25f * d, cx + r - 0.25f * d, y + r - 0.25f * d, fill)
                    }
                }
            }
            MarkerKind.Ordered -> {
                textPaint.reset()
                textPaint.isAntiAlias = true
                textPaint.textSize = env.body * d
                textPaint.color = px(p.text)
                textPaint.textAlign = Paint.Align.RIGHT
                c.drawText(l.markerText, l.markerX + 20.6f * d, l.top + lay.getLineBaseline(0), textPaint)
            }
            MarkerKind.Check -> {
                val left = l.markerX + 3.2f * d
                val top = l.top + (l.rowHeight - 15f * d) / 2f
                val rect = RectF(left + 0.5f * d, top + 0.5f * d, left + 14.5f * d, top + 14.5f * d)
                if (l.checked) {
                    fill.style = Paint.Style.FILL
                    fill.color = px(p.accent)
                    c.drawRoundRect(rect, 2.5f * d, 2.5f * d, fill)
                    stroke.strokeWidth = 1.6f * d
                    stroke.color = 0xFFFFFFFF.toInt()
                    stroke.strokeCap = Paint.Cap.ROUND
                    val path = Path()
                    path.moveTo(left + 4f * d, top + 7.8f * d)
                    path.lineTo(left + 6.5f * d, top + 10.3f * d)
                    path.lineTo(left + 11f * d, top + 4.8f * d)
                    c.drawPath(path, stroke)
                    stroke.strokeCap = Paint.Cap.BUTT
                } else {
                    fill.style = Paint.Style.FILL
                    fill.color = px(p.bg)
                    c.drawRoundRect(rect, 2.5f * d, 2.5f * d, fill)
                    stroke.strokeWidth = d
                    stroke.color = px(p.textMuted)
                    c.drawRoundRect(rect, 2.5f * d, 2.5f * d, stroke)
                }
            }
            MarkerKind.None -> {}
        }
    }

    // Selection handles: a drop under each end of a range ---------------------------------------------------------------

    private val handleR get() = 8f * d

    private fun handleCenter(g: BoxGeometry, offset: Int): Pair<Float, Float> {
        val r = g.caretRect(offset)
        return r.left to (r.bottom + handleR)
    }

    private fun drawHandles(c: Canvas, g: BoxGeometry, a: Int, z: Int) {
        fill.style = Paint.Style.FILL
        fill.color = px(env.palette.accentSolid)
        for (o in intArrayOf(a, z)) {
            val (x, y) = handleCenter(g, o)
            c.drawCircle(x, y, handleR, fill)
            val stem = Path()
            stem.moveTo(x - 1.5f * d, y - handleR + d)
            stem.lineTo(x + 1.5f * d, y - handleR + d)
            stem.lineTo(x, y - handleR - 5f * d)
            stem.close()
            c.drawPath(stem, fill)
        }
    }

    private fun handleAt(x: Float, y: Float): Int {
        val r = input.render.view.selection
        val a = min(r.anchor.toInt(), r.head.toInt())
        val z = max(r.anchor.toInt(), r.head.toInt())
        if (a == z) return 0
        val g = geo()
        val reach = 26f * d
        val (sx, sy) = handleCenter(g, a)
        val (ex, ey) = handleCenter(g, z)
        val ds = hypot(x - padX - sx, y - padY - sy)
        val de = hypot(x - padX - ex, y - padY - ey)
        return when {
            ds < reach && ds <= de -> 1
            de < reach -> 2
            else -> 0
        }
    }

    // Touch -------------------------------------------------------------------------------------------------------------

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (pictureTouch(event)) return true
        if (selectModeTouch(event)) return true
        if (pickTouch(event)) return true
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                if (isFocused && startImageResize(event.x, event.y)) {
                    parent?.requestDisallowInterceptTouchEvent(true)
                    return true
                }
                val h = if (isFocused || lookFocused) handleAt(event.x, event.y) else 0
                if (h != 0) {
                    dragging = h
                    val s = input.render.view.selection
                    dragFixed = if (h == 1) max(s.anchor.toInt(), s.head.toInt()) else min(s.anchor.toInt(), s.head.toInt())
                    parent?.requestDisallowInterceptTouchEvent(true)
                    return true
                }
            }
            MotionEvent.ACTION_MOVE -> if (resizing != null) {
                val r = resizing!!
                val dx = (event.x - r.downX) / d
                resizing = ImageResize.Drag(r.line, r.pos, r.startDp, r.availDp, r.downX, ImageResize.width(r.startDp, if (r.left) -dx else dx, r.availDp), r.naturalW, r.naturalH, r.left)
                invalidate()
                return true
            } else if (dragging != 0) {
                val g = geo()
                // The finger holds the drop, which hangs below the line: aim at the line above the finger.
                val o = g.offsetAt(event.x - padX, event.y - padY - handleR - 4f * d)
                input.setSelection(dragFixed, o)
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (resizing != null) {
                val r = resizing!!
                resizing = null
                if (event.actionMasked == MotionEvent.ACTION_UP && r.widthDp != r.startDp) {
                    val (n, a) = ImageResize.command(r.pos, r.widthDp, r.naturalW, r.naturalH)
                    runFormat(n, a)
                }
                invalidate()
                return true
            } else if (dragging != 0) {
                dragging = 0
                showActionMode()
                return true
            }
        }
        return gestures.onTouchEvent(event)
    }

    // Image resize: a selected picture shows a handle on each bottom corner; dragging one sets the width (one setImageWidth at the end) ----------

    private var resizing: ImageResize.Drag? = null

    /** The image line the selection is (a tapped picture is node-selected), if any. */
    private fun selectedImageLine(): LineBox? {
        if (input.selStart == input.selEnd) return null
        return geo().lines.firstOrNull { it.layout == null && it.line.kind == "image" && it.start == input.selStart && it.end == input.selEnd }
    }

    /** The picture's rect (box px, no padding) and its natural size, once it is loaded. */
    private fun imageRect(l: LineBox): Triple<RectF, Int, Int>? {
        val json = l.line.attrsJson ?: return null
        val img = env.media?.peek(BoxLayoutBuilder.jsonField(json, "src").orEmpty()) ?: return null
        val size = com.notivelo.app.media.MediaSizing.imageSize(
            BoxLayoutBuilder.jsonNumber(json, "width"), BoxLayoutBuilder.jsonNumber(json, "height"), img.naturalW, img.naturalH, l.width / d,
        )
        val rw = resizing?.takeIf { it.line == l.index }?.widthDp
        val shown = if (rw != null) ImageResize.size(rw, img.naturalW, img.naturalH) else size
        return Triple(RectF(l.x, l.top, l.x + shown.first * d, l.top + shown.second * d), img.naturalW, img.naturalH)
    }

    /** The web's selected image: a 2 dp accent outline and corner handles (bottom left and right). */
    private fun drawImageHandle(c: Canvas, l: LineBox) {
        val (rect, _, _) = imageRect(l) ?: return
        stroke.strokeWidth = 2f * d
        stroke.color = px(env.palette.accent)
        c.drawRoundRect(rect, 8f * d, 8f * d, stroke)
        fill.style = Paint.Style.FILL
        for (cx in floatArrayOf(rect.left, rect.right)) {
            fill.color = px(env.palette.accent)
            c.drawCircle(cx, rect.bottom, 7f * d, fill)
            fill.color = px(env.palette.bg)
            c.drawCircle(cx, rect.bottom, 3.5f * d, fill)
        }
    }

    /** A tap at (x, y) (view px) in the blank band beside a top-level picture (ImageBeside): [onBesideImage] makes a box there. */
    private fun besideImageAt(x: Float, y: Float): Boolean {
        val make = onBesideImage ?: return false
        if (env.selecting || resizing != null) return false
        val lx = x - padX
        val ly = y - padY
        for (l in geo().lines) {
            if (l.layout != null || l.line.kind != "image" || l.line.containers.isNotEmpty()) continue
            val rect = imageRect(l)?.first ?: continue
            // The band runs to the box's right edge (its padding included), as on the web.
            if (ImageBeside.inBand(rect.top, rect.bottom, rect.right, width - padX, lx, ly, ImageBeside.GAP * d)) {
                make(x, rect.top + padY)
                return true
            }
        }
        return false
    }

    /** A touch on one of the selected picture's corner handles starts a resize. */
    private fun startImageResize(x: Float, y: Float): Boolean {
        val l = selectedImageLine() ?: return false
        val (rect, nw, nh) = imageRect(l) ?: return false
        val right = hypot(x - padX - rect.right, y - padY - rect.bottom)
        val left = hypot(x - padX - rect.left, y - padY - rect.bottom)
        if (min(right, left) > 24f * d) return false
        val w = rect.width() / d
        resizing = ImageResize.Drag(l.index, l.line.pos.toInt(), w, l.width / d, x, w, nw, nh, left < right)
        return true
    }

    // Images phase B (docs/design/images.md): a long press on a top-level picture, then a move past 4 dp, drags it ------------------

    /** A press on a picture: its line's start, its top-level index, its rect (content px); [live] once it drags. */
    private class PicPress(val start: Int, val index: Int, val rect: RectF, val src: String, val downX: Float, val downY: Float, val downTime: Long) {
        var live = false
        var dx = 0f
        var dy = 0f
    }

    private var picPress: PicPress? = null

    /** Held long enough without moving: the page must not scroll under the drag that may follow. */
    private val picArm = Runnable { if (picPress != null) parent?.requestDisallowInterceptTouchEvent(true) }

    /** The top-level picture under (x, y) (view px), if any. */
    private fun pictureAt(x: Float, y: Float): PicPress? {
        for (l in geo().lines) {
            if (l.layout != null || l.line.kind != "image" || l.line.containers.isNotEmpty()) continue
            val rect = imageRect(l)?.first ?: continue
            if (!rect.contains(x - padX, y - padY)) continue
            val index = input.engine.blockIndexAt(l.start, false) ?: return null
            val src = l.line.attrsJson?.let { BoxLayoutBuilder.jsonField(it, "src") }.orEmpty()
            return PicPress(l.start, index, RectF(rect), src, 0f, 0f, 0L)
        }
        return null
    }

    private fun endPictureDrag(p: PicPress) {
        removeCallbacks(picArm)
        if (p.live) {
            dropLineY = null
            if (pictureBox) onPictureMove?.invoke(0f, 0f)
            invalidate()
        }
    }

    /** Esc during the drag: nothing moves. */
    private fun cancelPictureDrag(): Boolean {
        val p = picPress ?: return false
        picPress = null
        endPictureDrag(p)
        return p.live
    }

    private fun pictureTouch(e: MotionEvent): Boolean {
        if (onPictureDrop == null) return false
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                picPress = null
                if (env.selecting || !isFocused) return false
                val hit = pictureAt(e.x, e.y) ?: return false
                picPress = PicPress(hit.start, hit.index, hit.rect, hit.src, e.rawX, e.rawY, e.eventTime)
                postDelayed(picArm, android.view.ViewConfiguration.getLongPressTimeout().toLong())
                return false
            }
            MotionEvent.ACTION_MOVE -> {
                val p = picPress ?: return false
                val dx = e.rawX - p.downX
                val dy = e.rawY - p.downY
                if (!p.live) {
                    if (resizing != null || dragging != 0) {
                        picPress = null
                        removeCallbacks(picArm)
                        return false
                    }
                    if (!com.notivelo.app.ui.page.PictureBox.dragging(dx, dy, com.notivelo.app.ui.page.PictureBox.DRAG_SLOP * d)) return false
                    if (e.eventTime - p.downTime < android.view.ViewConfiguration.getLongPressTimeout()) {
                        // Moved before the long press: a scroll or a selection, not a drag.
                        picPress = null
                        removeCallbacks(picArm)
                        return false
                    }
                    p.live = true
                    stopActionMode()
                    parent?.requestDisallowInterceptTouchEvent(true)
                    val cancel = MotionEvent.obtain(e)
                    cancel.action = MotionEvent.ACTION_CANCEL
                    gestures.onTouchEvent(cancel)
                    cancel.recycle()
                }
                p.dx = dx
                p.dy = dy
                if (pictureBox) {
                    onPictureMove?.invoke(dx, dy)
                } else {
                    val inside = e.x >= 0f && e.x <= width && e.y >= 0f && e.y <= height
                    dropLineY = if (inside) BlockDrag.dropSpot(geo(), input.engine, e.y - padY)?.lineY else null
                }
                invalidate()
                return true
            }
            MotionEvent.ACTION_UP -> {
                val p = picPress ?: return false
                picPress = null
                endPictureDrag(p)
                if (!p.live) return false
                val inside = !pictureBox && e.x >= 0f && e.x <= width && e.y >= 0f && e.y <= height
                if (inside) {
                    // Between this box's own lines: the block moves here (one engine step).
                    val spot = BlockDrag.dropSpot(geo(), input.engine, e.y - padY)
                    if (spot != null && spot.offset != p.start) {
                        input.engine.moveBlock(p.start, spot.offset, spot.after)
                        input.refresh(false)
                    }
                } else {
                    val at = IntArray(2)
                    getLocationInWindow(at)
                    onPictureDrop?.invoke(
                        PictureDrop(p.index, at[0] + e.x, at[1] + e.y, padX + p.rect.left + p.dx, padY + p.rect.top + p.dy, p.rect.width(), p.dx, p.dy),
                    )
                }
                return true
            }
            MotionEvent.ACTION_CANCEL -> return cancelPictureDrag()
        }
        return false
    }

    /** The dragged picture, faded, under the finger (an inline picture; a picture box moves itself). Canvas at content px. */
    private fun drawPictureGhost(c: Canvas) {
        val p = picPress ?: return
        if (!p.live || pictureBox) return
        val img = env.media?.peek(p.src) ?: return
        val r = RectF(p.rect)
        r.offset(p.dx, p.dy)
        bitmapPaint.alpha = 140
        c.drawBitmap(img.bitmap, null, r, bitmapPaint)
        bitmapPaint.alpha = 255
        stroke.strokeWidth = 2f * d
        stroke.color = px(env.palette.accent)
        c.drawRoundRect(r, 8f * d, 8f * d, stroke)
    }

    /** The selected picture's top-level index, its rect (content px), for the image bar. */
    private fun selectedPicture(): Pair<Int, RectF>? {
        val l = selectedImageLine() ?: return null
        if (l.line.containers.isNotEmpty()) return null
        val rect = imageRect(l)?.first ?: return null
        val index = input.engine.blockIndexAt(l.start, false) ?: return null
        return index to rect
    }

    /** The image bar's Float on page / Put back in text. */
    private fun pictureAction(id: Int): Boolean {
        val (index, rect) = selectedPicture() ?: return false
        stopActionMode()
        return when (id) {
            FLOAT_ITEM -> onPictureFloat?.let { it(index, padX + rect.left, padY + rect.top, rect.width()); true } ?: false
            PUT_BACK_ITEM -> onPicturePutBack?.let { it(index); true } ?: false
            else -> false
        }
    }

    /** Escape and Delete on a selected picture (docs/design/images.md, Keyboard); Esc also cancels a drag. */
    private fun pictureKey(event: KeyEvent): Boolean {
        val code = event.keyCode
        if (code == KeyEvent.KEYCODE_ESCAPE && picPress?.live == true) return cancelPictureDrag()
        if (event.isCtrlPressed || event.isMetaPressed || event.isAltPressed || menuShown != null) return false
        if (code == KeyEvent.KEYCODE_ESCAPE) {
            val cb = onPictureEscape ?: return false
            if (selectedImageLine() == null) return false
            stopActionMode()
            cb()
            return true
        }
        if ((code == KeyEvent.KEYCODE_DEL || code == KeyEvent.KEYCODE_FORWARD_DEL) && pictureBox && selectedImageLine() != null) {
            // The engine deletes the picture as usual; a picture box left with nothing in it then goes.
            post { if (input.render.view.text.isBlank()) onPictureEmptied?.invoke() }
        }
        return false
    }


    // Picked lines (LinePicks) and the block grip (BlockDrag) -----------------------------------------------------------------

    /** The picks and the live selection as drawn; empty when nothing is picked. */
    private var pickDraw: List<IntRange> = emptyList()
    private var pickPress = false

    /** The block the grip drags (drawn in the accent tint) and the drop line in this box (content px). */
    private var dragExtent: IntRange? = null
    private var dropLineY: Float? = null

    /** Where the grip goes: the caret's block (or the first pick's); null hides it. */
    var onGrip: ((GripSpec?) -> Unit)? = null

    private fun updatePicks() {
        pickDraw = if (input.engine.pickCount() > 0) input.engine.pickRanges().filter { !it.isEmpty() } else emptyList()
    }

    private fun updateGrip() {
        val cb = onGrip ?: return
        val at = pickDraw.firstOrNull()?.first ?: input.render.view.selection.head.toInt()
        val from = input.engine.blockExtent(at)?.first ?: at
        val l = geo().lineAt(from)
        cb(if (l == null) null else GripSpec(from, l.top + padY, l.rowHeight.toFloat()))
    }

    private fun drawPicks(c: Canvas, g: BoxGeometry) {
        val ext = dragExtent
        if (pickDraw.isEmpty() && ext == null) return
        fill.style = Paint.Style.FILL
        fill.color = px(env.palette.accent.copy(alpha = 0.28f))
        for (r in pickDraw) c.drawPath(g.selectionPath(r.first, r.last + 1, 6f * d), fill)
        if (ext != null && pickDraw.isEmpty()) c.drawPath(g.selectionPath(ext.first, maxOf(ext.first, ext.last + 1), 6f * d), fill)
    }

    /** Ctrl-tap (hardware keyboard) picks or unpicks the line; a plain press drops the picks. True when the touch is taken. */
    /** The task line under (x, y) (view px), anywhere across its row: its task id, or null. */
    private fun taskLineAt(x: Float, y: Float): String? {
        val ly = y - padY
        val line = geo().lines.firstOrNull { !it.hidden && it.line.kind == "taskRef" && ly >= it.top && ly <= it.top + it.height } ?: return null
        return line.line.taskId
    }

    /** A task line's circle is under (x, y) (view px): the part of the line a tap ticks (`taskTapAt`). */
    private fun taskCircleAt(x: Float, y: Float): Boolean {
        val ly = y - padY
        val line = geo().lines.firstOrNull { !it.hidden && it.line.kind == "taskRef" && ly >= it.top && ly <= it.top + it.height } ?: return false
        return x - padX - line.x >= 0f && TaskLines.hit(x - padX - line.x, d) == TaskLines.Hit.Circle
    }

    /** Select mode: the hand over task lines (a mouse), showing they can be picked, not a text cursor. Otherwise the hand over a
     * task's circle (a button: a click ticks it; the web's cursor: pointer). */
    override fun onResolvePointerIcon(event: MotionEvent, pointerIndex: Int): android.view.PointerIcon? {
        val x = event.getX(pointerIndex)
        val y = event.getY(pointerIndex)
        if ((env.selecting && taskLineAt(x, y) != null) || (onToggleTask != null && taskCircleAt(x, y))) {
            return android.view.PointerIcon.getSystemIcon(context, android.view.PointerIcon.TYPE_HAND)
        }
        return super.onResolvePointerIcon(event, pointerIndex)
    }

    /** The task line a select-mode press started on (null: not one). */
    private var selectPress: String? = null

    /**
     * The Task menu's "Select tasks" mode: task lines are read-only. A tap anywhere on a line (circle, title or chips) toggles its pick,
     * Shift+tap with a hardware keyboard picks the range from the last pick; no caret, no text selection, no keyboard.
     */
    private fun selectModeTouch(e: MotionEvent): Boolean {
        val tm = taskModel
        val page = env.pageId
        if (!env.selecting || tm == null || page == null) {
            selectPress = null
            return false
        }
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                selectPress = taskLineAt(e.x, e.y)
                if (selectPress != null) {
                    stopActionMode()
                    hideKeyboard()
                }
                return selectPress != null
            }
            MotionEvent.ACTION_MOVE -> return selectPress != null
            MotionEvent.ACTION_UP -> {
                val id = selectPress ?: return false
                selectPress = null
                if (taskLineAt(e.x, e.y) == id) {
                    if ((e.metaState and KeyEvent.META_SHIFT_ON) != 0) tm.pickRange(pageTaskOrder(), id, page) else tm.pick(id, page)
                }
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                val had = selectPress != null
                selectPress = null
                return had
            }
        }
        return selectPress != null
    }

    /** This box's task lines in the order they are drawn (Shift+tap ranges in the editing view). */
    private fun pageTaskOrder(): List<String> = geo().lines.mapNotNull { if (it.line.kind == "taskRef" && !it.hidden) it.line.taskId else null }

    fun hideKeyboard() {
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager ?: return
        imm.hideSoftInputFromWindow(windowToken, 0)
    }

    private fun pickTouch(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                pickPress = isFocused && LinePicks.pickGesture(e.metaState)
                if (!pickPress && pickDraw.isNotEmpty()) {
                    input.engine.pickClear(false)
                    input.refresh(false)
                    updatePicks()
                    invalidate()
                }
                return pickPress
            }
            MotionEvent.ACTION_MOVE -> return pickPress
            MotionEvent.ACTION_UP -> if (pickPress) {
                pickPress = false
                input.engine.pickToggleLine(geo().offsetAt(e.x - padX, e.y - padY))
                input.refresh(false)
                updatePicks()
                invalidate()
                return true
            }
            MotionEvent.ACTION_CANCEL -> if (pickPress) {
                pickPress = false
                return true
            }
        }
        return false
    }

    private fun toLocal(wx: Float, wy: Float): Pair<Float, Float> {
        val loc = IntArray(2)
        getLocationInWindow(loc)
        return (wx - loc[0]) to (wy - loc[1])
    }

    /** The caret to the start of this box's [index]th non-empty heading (the page outline); false when there is none. */
    fun caretToHeading(index: Int): Boolean {
        val v = input.render.view
        val l = v.lines.filter { it.kind == "heading" && v.text.substring(it.offset.toInt(), minOf(v.text.length, (it.offset + it.len).toInt())).isNotBlank() }
            .getOrNull(index) ?: return false
        input.setSelection(l.offset.toInt(), l.offset.toInt())
        return true
    }

    // The block menu (a tap on the grip; the web's block handle menu, Mac audit #31) ---------------------------------------------

    /** Turn into task: the caret's line becomes a task line (the engine's Mod+Enter). */
    fun turnLineIntoTask() {
        input.sendChord("Mod+Enter")
        onEdited?.invoke()
        refocusAfterPopup()
    }

    /** Add line below: an empty line after the caret's line, the caret on it. */
    fun addLineBelow() {
        val v = input.render.view
        val head = v.selection.head.toInt()
        val line = v.lines.firstOrNull { head >= it.offset.toInt() && head <= (it.offset + it.len).toInt() }
        val end = (line?.let { (it.offset + it.len).toInt() } ?: v.text.length).coerceIn(0, v.text.length)
        input.setSelection(end, end)
        input.sendChord("Enter")
        onEdited?.invoke()
        refocusAfterPopup()
    }

    /** Delete line: the caret's line goes (picked, then deleted, as a picked line's Backspace). */
    fun deleteCaretLine() {
        if (input.composing) input.finishComposingText()
        val e = input.engine
        val head = input.render.view.selection.head.toInt()
        e.pickClear(false)
        e.pickToggleLine(head)
        e.pickDelete()
        input.refresh(false)
        updatePicks()
        invalidate()
        onEdited?.invoke()
        refocusAfterPopup()
    }

    /** The grip's drag starts: the block (or the picks) shows as taken. */
    fun beginBlockDrag(from: Int) {
        dragExtent = if (pickDraw.isEmpty()) input.engine.blockExtent(from) ?: (from until from) else null
        invalidate()
    }

    /** The finger at window px [wx], [wy]: the drop line follows it while it is over this box. True when over this box. */
    fun dragOver(wx: Float, wy: Float): Boolean {
        val (x, y) = toLocal(wx, wy)
        val inside = x >= 0f && y >= 0f && x <= width && y <= height
        dropLineY = if (inside) BlockDrag.dropSpot(geo(), input.engine, y - padY)?.lineY else null
        invalidate()
        return inside
    }

    fun endBlockDrag() {
        dragExtent = null
        dropLineY = null
        invalidate()
    }

    /** Drop in this box at window px: the block holding [from] (or the picks) moves there. One undo step. */
    fun dropHere(from: Int, wx: Float, wy: Float): Boolean {
        val (_, y) = toLocal(wx, wy)
        val spot = BlockDrag.dropSpot(geo(), input.engine, y - padY) ?: return false
        val e = input.engine
        val done = if (e.pickCount() > 0) e.pickMoveTo(spot.offset, spot.after) else e.moveBlock(from, spot.offset, spot.after)
        input.refresh(false)
        return done
    }

    private var codeLanguages: List<com.notivelo.core.CodeLanguage> = emptyList()

    /** The code block header's words: the language the core reports on the block's first line. */
    private fun codeHeaderLabel(b: BlockBox, g: BoxGeometry): String {
        val lang = g.lines.getOrNull(b.firstLine)?.line?.codeLanguage
        if (lang.isNullOrEmpty()) return "Plain text"
        if (codeLanguages.isEmpty()) codeLanguages = input.engine.codeLanguages()
        return CodeLang.name(lang, codeLanguages)
    }

    private fun calloutEmojiOf(b: BlockBox, g: BoxGeometry): String = g.lines.getOrNull(b.firstLine)?.line?.calloutEmoji ?: "💡"

    /** The emoji picker was asked for (a tap on a callout's emoji): the host shows it at ([x], [y]) px in this view; null closes it. */
    var onEmojiMenu: ((EmojiMenuRequest?) -> Unit)? = null

    private fun calloutEmojiTapAt(x: Float, y: Float): Boolean {
        val cb = onEmojiMenu ?: return false
        val g = geo()
        val bx = x - padX
        val by = y - padY
        val b = g.blocks.firstOrNull { it.kind == BlockKind.Callout && by >= it.top && by <= it.top + 52f * d && bx <= 52f * d } ?: return false
        val first = g.lines.getOrNull(b.firstLine) ?: return false
        input.setSelection(first.start, first.start)
        val cur = first.line.calloutEmoji ?: "💡"
        cb(EmojiMenuRequest(cur, (padX + 8f * d).roundToInt(), (b.top + padY + 44f * d).roundToInt()))
        return true
    }

    /** The picker's choice: `setCalloutEmoji` on the caret's callout. */
    fun pickCalloutEmoji(e: String) {
        onEmojiMenu?.invoke(null)
        runFormat("setCalloutEmoji", "{\"emoji\":${Suggestions.jsonString(e)}}")
    }

    /** The code language menu was asked for (a tap on a code block's header): the host shows it at ([x], [y]) px in this view; null closes it. */
    var onCodeLanguageMenu: ((CodeMenuRequest?) -> Unit)? = null

    /** A tap on a code block's language (its header's left part, box px): the caret goes into the block and the menu opens. */
    private fun codeHeaderAt(x: Float, y: Float): Boolean {
        val cb = onCodeLanguageMenu ?: return false
        val g = geo()
        val bx = x - padX
        val by = y - padY
        val b = g.blocks.firstOrNull { it.kind == BlockKind.Code && by >= it.top && by <= it.top + 30f * d && bx <= 160f * d } ?: return false
        val first = g.lines.getOrNull(b.firstLine) ?: return false
        input.setSelection(first.start, first.start)
        val lang = input.engine.codeLanguage() ?: return false
        if (codeLanguages.isEmpty()) codeLanguages = input.engine.codeLanguages()
        cb(CodeMenuRequest(lang, codeLanguages, (padX + 8f * d).roundToInt(), (b.top + padY + 30f * d).roundToInt()))
        return true
    }

    /** A tap on a code block's "Copy" (its header's right part): the block's code goes to the clipboard as plain text (Mac audit #60). */
    private fun codeCopyAt(x: Float, y: Float): Boolean {
        val g = geo()
        val bx = x - padX
        val by = y - padY
        val w = width - 2 * padX
        val b = g.blocks.firstOrNull { it.kind == BlockKind.Code && by >= it.top && by <= it.top + 30f * d && bx >= w - 72f * d } ?: return false
        val first = g.lines.getOrNull(b.firstLine) ?: return false
        val last = g.lines.getOrNull(b.lastLine) ?: return false
        val t = input.text
        val from = first.start.coerceIn(0, t.length)
        val to = last.end.coerceIn(from, t.length)
        // Object lines (U+FFFC) are not code.
        val code = t.substring(from, to).replace(OBJECT_CHAR, "")
        clipboard()?.setPrimaryClip(ClipData.newPlainText("Code", code))
        return true
    }

    /** The menu's pick: `setCodeLanguage` on the caret's block. */
    fun pickCodeLanguage(id: String) {
        onCodeLanguageMenu?.invoke(null)
        CodeLang.command(id).let { (n, a) -> runFormat(n, a) }
    }

    /** A tap: focus, put the caret there (an object line's tap selects the node), show the keyboard. */
    fun tapAt(x: Float, y: Float) {
        stopActionMode()
        // Well right of a picture: a new box there, not the caret after it (ImageBeside.kt).
        if (besideImageAt(x, y)) return
        // A checklist item's box ticks or unticks it: no caret move, no keyboard.
        if (checkboxTapAt(x, y)) return
        if (!isFocused) requestFocus()
        if (codeCopyAt(x, y)) return
        if (codeHeaderAt(x, y)) return
        if (calloutEmojiTapAt(x, y)) return
        if (taskTapAt(x, y)) return
        // A tap on a link's text opens it (NoteLinks.kt openNoteLink); just before or after it places the caret.
        val link = linkAt(x, y)
        val open = onOpenLink
        if (link != null && open != null) {
            open(link.second)
            return
        }
        if (placeCaretAt(x, y)) return
        commentAt(input.selStart)?.let { id -> onOpenComment?.invoke(id) }
        // A tapped picture is selected as a whole: its menu offers Alt text… (Mac audit 61).
        if (onImageAlt != null && selectedImageLine() != null) showActionMode()
        // A tap on a misspelt word selects it and offers the checker's suggestions in the selection menu.
        val miss = if (input.selStart == input.selEnd) Spelling.at(spellIssues, input.selStart) else null
        if (miss != null && miss.suggestions.isNotEmpty()) {
            input.setSelection(miss.from, miss.to)
            showActionMode()
        }
        openFileAt(x, y)
        showKeyboard()
    }

    /** The checklist item whose box is under (x, y) (view px): its line's offset in the view text, or null. The box is drawn,
     *  not a control (drawMarker), so it is found here; it answers taps 44 dp tall and a little wider than drawn. */
    fun checkboxAt(x: Float, y: Float): Int? {
        val lx = x - padX
        val ly = y - padY
        var best: LineBox? = null
        var bestDy = Float.MAX_VALUE
        for (l in geo().lines) {
            if (l.marker != MarkerKind.Check || l.layout == null) continue
            val left = l.markerX + 3.2f * d
            val dy = kotlin.math.abs(ly - (l.top + l.rowHeight / 2f))
            // Items sit closer than 44 dp: the nearest box answers.
            if (lx >= left - 12f * d && lx <= left + 15f * d + 5f * d && dy <= 22f * d && dy < bestDy) {
                best = l
                bestDy = dy
            }
        }
        return best?.start
    }

    /** Tick or untick the checklist item whose box is under (x, y), saved and synced like any edit. False off a box. */
    fun checkboxTapAt(x: Float, y: Float): Boolean {
        val offset = checkboxAt(x, y) ?: return false
        engineEdit { it.toggleChecked(offset) }
        return true
    }

    /** A tap on a task line: the circle ticks the task, the title takes the keyboard (the engine's `focusTitle`).
     *  Also the editor's first tap (BoxEditor), so a tap on a task's title puts the caret there the first time too. */
    fun taskTapAt(x: Float, y: Float): Boolean {
        val g = geo()
        val line = g.lineAt(g.offsetAt(x - padX, y - padY)) ?: return false
        if (line.line.kind != "taskRef") return false
        val ly = y - padY
        if (ly < line.top || ly > line.top + line.height) return false
        val id = line.line.taskId ?: return false
        when (TaskLines.hit(x - padX - line.x, d)) {
            TaskLines.Hit.Circle -> onToggleTask?.invoke(id) ?: return false
            TaskLines.Hit.Title -> {
                if (onTaskTitle == null) return false
                // The field's caret goes where the title was tapped (`updateTaskTitle`), in this one tap.
                titleTap = id to x
                runFormat("focusTitle", "{\"id\":\"${id.replace("\"", "")}\"}")
            }
        }
        return true
    }

    /** The editor's first tap was on the drawn title of task [id] (TitlePress): that title takes the keyboard, the caret at
     *  [caret] (a character offset in the title). False when the task is not a line of this box. */
    fun focusTaskTitleAt(id: String, caret: Int): Boolean {
        if (onTaskTitle == null || env.selecting || env.tasks[id]?.locked == true) return false
        if (geo().lines.none { it.line.kind == "taskRef" && it.line.taskId == id }) return false
        titleCaret = id to caret
        runFormat("focusTitle", "{\"id\":\"${id.replace("\"", "")}\"}")
        return true
    }

    /** The flagged word the selection is exactly on (the selection menu then offers its suggestions). */
    private fun spellMenuIssue(): SpellIssue? = spellIssues.firstOrNull { it.from == input.selStart && it.to == input.selEnd }

    /** A suggestion picked: it replaces the word (one undo step, the marks kept), the caret after it. */
    private fun replaceMisspelt(index: Int): Boolean {
        val issue = spellMenuIssue() ?: return false
        val word = issue.suggestions.getOrNull(index) ?: return false
        stopActionMode()
        if (input.composing) input.engine.finishComposition()
        if (!input.engine.replaceRange(issue.from, issue.to, word)) return false
        spellIssues = spellIssues - issue
        input.refresh(false)
        input.setSelection(issue.from + word.length, issue.from + word.length)
        onEdited?.invoke()
        return true
    }

    /** Red wavy underlines under the flagged words (not the word being typed). */
    private fun drawSpelling(c: Canvas, g: BoxGeometry, typing: Boolean, caret: Int) {
        val shown = Spelling.visible(spellIssues, caret, typing)
        if (shown.isEmpty()) return
        stroke.strokeWidth = 1.2f * d
        stroke.color = px(env.palette.danger)
        val n = input.text.length
        for (i in shown) {
            if (i.to > n) continue
            val a = g.caretRect(i.from)
            val b = g.caretRect(i.to)
            if (b.left <= a.left || kotlin.math.abs(a.top - b.top) > 1f) continue
            val y = a.bottom - 1.5f * d
            val path = android.graphics.Path()
            val step = 2f * d
            var x = a.left
            path.moveTo(x, y)
            var up = true
            while (x < b.left) {
                val nx = kotlin.math.min(x + step, b.left)
                path.lineTo(nx, if (up) y - 1.5f * d else y)
                up = !up
                x = nx
            }
            c.drawPath(path, stroke)
        }
    }

    /** Ask the checker about the box's text again (after the text changed; it waits for a pause). */
    private fun checkSpelling() {
        val r = input.render
        speller?.check(r.view.text, r.view.lines, r.textRevision.toLong())
    }

    /** The comment thread anchored on the text at [offset], if any (the innermost: the last mark of the run). */
    private fun commentAt(offset: Int): String? {
        val l = geo().lineAt(offset) ?: return null
        val rel = offset - l.start
        val run = l.line.runs.firstOrNull { rel >= it.from.toInt() && rel < (it.from + it.len).toInt() } ?: return null
        return run.marks.lastOrNull { it.kind == com.notivelo.core.ViewMarkKind.COMMENT }?.value
    }

    /** Tell the host where the focused task title is (each frame; only when it moved or changed). */
    private fun updateTaskTitle() {
        val cb = onTaskTitle ?: return
        TaskLines.settle(localTitles, env.tasks)
        // Select mode: task titles are read-only (no field, no keyboard) until Done selecting.
        if (env.selecting) {
            if (taskTitleSig != null) {
                taskTitleSig = null
                cb(null)
            }
            return
        }
        val id = input.render.focusTaskId
        val line = id?.let { t -> geo().lines.firstOrNull { it.line.kind == "taskRef" && it.line.taskId == t } }
        if (id == null || line == null) {
            if (taskTitleSig != null) {
                taskTitleSig = null
                cb(null)
                if (isAttachedToWindow) post { requestFocus(); showKeyboard() }
            }
            return
        }
        val left = padX + line.x + 36f * d
        val title = localTitles[id] ?: env.tasks[id]?.title ?: ""
        // A tap on the title: the character offset under it, measured as the title is drawn (16 sp body text from `left`).
        val caret = titleCaret?.takeIf { it.first == id }?.second?.coerceIn(0, title.length) ?: titleTap?.takeIf { it.first == id }?.second?.let { tx ->
            val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = env.body * d }
            paint.getOffsetForAdvance(title, 0, title.length, 0, title.length, false, (tx - left).coerceAtLeast(0f))
        } ?: -1
        if (titleTap?.first == id) titleTap = null
        if (titleCaret?.first == id) titleCaret = null
        val req = TaskTitleRequest(
            id, title,
            left.roundToInt(), (padY + line.top).roundToInt(), (width - padX - left).roundToInt(), line.height.roundToInt(), caret,
        )
        val sig = "$id:${req.x}:${req.y}:${req.width}:${req.height}"
        if (sig == taskTitleSig) return
        taskTitleSig = sig
        cb(req)
    }

    /** The title field's text changed: the task's new title. */
    fun setTaskTitle(text: String) {
        val id = input.render.focusTaskId ?: return
        localTitles[id] = text
        if (input.engine.replaceTitle(text)) onEdited?.invoke()
        input.refresh(false)
    }

    /**
     * Comment: the selection gets the new thread's anchor (`setComment`, as the web marks it before the first comment is
     * written; cancelling takes it off again). The quote is the selected text, or null when nothing is selected.
     */
    fun startComment(threadId: String): String? {
        val quote = CommentQuote.of(input.selectedText()) ?: return null
        if (!runFormat("setComment", "{\"threadId\":\"${threadId.replace("\"", "")}\"}")) return null
        return quote
    }

    /** Enter, Backspace (empty title, or at its start: `BackspaceAtStart`), Tab, Shift+Tab or Escape in the title field. */
    fun taskTitleKey(chord: String) {
        val id = input.render.focusTaskId ?: return
        if (chord == "Escape") {
            // Back to the box's text, after the task line.
            val line = geo().lines.firstOrNull { it.line.kind == "taskRef" && it.line.taskId == id }
            if (line != null) input.setSelection(line.end, line.end)
            return
        }
        if (chord == "BackspaceAtStart") {
            runFormat("titleBackspaceAtStart") // refreshes and reports the edit itself
            return
        }
        input.sendChord(chord)
        onEdited?.invoke()
    }

    /** A tap on a file card opens its file (the node is selected too). */
    private fun openFileAt(x: Float, y: Float) {
        val g = geo()
        val line = g.lineAt(g.offsetAt(x - padX, y - padY)) ?: return
        if (line.line.kind != "fileAttachment") return
        val json = line.line.attrsJson ?: return
        val url = BoxLayoutBuilder.jsonField(json, "url") ?: return
        onOpenMedia?.invoke(url, BoxLayoutBuilder.jsonField(json, "name") ?: "file", BoxLayoutBuilder.jsonField(json, "mime").orEmpty())
    }

    /** Put the caret at a point of this view (px). True when a task line's title took the keyboard instead (then nothing else to do;
     *  [titles] false, as a drop is: the line is selected). */
    fun placeCaretAt(x: Float, y: Float, titles: Boolean = true): Boolean {
        val g = geo()
        val o = g.offsetAt(x - padX, y - padY)
        val line = g.lineAt(o)
        // A task line (an editable task, not select mode): its title takes the keyboard, the caret under the tap (at the end right
        // of the text; `updateTaskTitle`), not the whole line selected.
        val taskId = line?.takeIf { it.line.kind == "taskRef" }?.line?.taskId
        val task = taskId?.let { env.tasks[it] }
        if (titles && taskId != null && task != null && !task.locked && !env.selecting && onTaskTitle != null) {
            titleTap = taskId to x
            runFormat("focusTitle", "{\"id\":\"${taskId.replace("\"", "")}\"}")
            return true
        }
        // Right of a picture: the caret goes beside it (typing makes a line after it, Enter a line below; the core's gap
        // caret), not on the picture, which typing would replace (Devon, 1.99.615).
        val pictureRight = line?.takeIf { it.layout == null && it.line.kind == "image" }?.let { imageRect(it)?.first?.right }
        if (line != null && pictureRight != null && x - padX > pictureRight) {
            input.setCaretBeside(line.end)
        } else if (line != null && line.layout == null && line.end > line.start) {
            input.setSelection(line.start, line.end)
        } else {
            input.setSelection(o, o)
        }
        return false
    }

    /** The link character under (x, y) (view px), hit on that character's own bounds: its view offset and address, or null. */
    private fun linkAt(x: Float, y: Float): Pair<Int, String>? {
        val g = geo()
        val lx = x - padX
        val ly = y - padY
        val o = g.offsetAt(lx, ly)
        val line = g.lineAt(o) ?: return null
        val lay = line.layout ?: return null
        val px = lx - line.x
        val py = ly - line.top
        // The offset nearest the point is either side of the character under it.
        for (c in intArrayOf(o, o - 1)) {
            val local = c - line.start
            if (local < 0 || local >= lay.text.length || c >= line.end) continue
            val href = LinkEdit.hrefAt(input.render, c) ?: continue
            val row = lay.getLineForOffset(local)
            val a = lay.getPrimaryHorizontal(local)
            val b = if (local + 1 >= lay.getLineEnd(row)) lay.getLineRight(row) else lay.getPrimaryHorizontal(local + 1)
            if (px >= min(a, b) && px <= max(a, b) && py >= lay.getLineTop(row) && py <= lay.getLineBottom(row)) return c to href
        }
        return null
    }

    /** A long-press on a link: the whole link selected, its menu offering Open link and Edit link. False off a link. */
    private fun selectLinkAt(x: Float, y: Float): Boolean {
        val (c, href) = linkAt(x, y) ?: return false
        val span = LinkEdit.spanAt(input.render, c, href) ?: return false
        if (!isFocused) requestFocus()
        input.setSelection(span.first, span.second)
        showKeyboard()
        showActionMode()
        return true
    }

    /** The link the selection is exactly on (the selection menu then offers Open link and Edit link), or null. */
    private fun selectedLink(): String? {
        val a = input.selStart
        val b = input.selEnd
        if (a >= b) return null
        val href = LinkEdit.hrefAt(input.render, a) ?: return null
        return href.takeIf { LinkEdit.spanAt(input.render, a, href) == (a to b) }
    }

    private fun selectWordAt(x: Float, y: Float) {
        if (!isFocused) requestFocus()
        val g = geo()
        val t = input.text
        val o = g.offsetAt(x - padX, y - padY)
        val line = g.lineAt(o)
        if (line != null && line.layout == null) {
            input.setSelection(line.start, line.end)
            showKeyboard()
            return
        }
        if (t.isEmpty()) return
        val bi = BreakIterator.getWordInstance()
        bi.setText(t)
        val probe = min(o, t.length - 1)
        var end = bi.following(probe)
        if (end == BreakIterator.DONE) end = t.length
        var start = bi.preceding(end)
        if (start == BreakIterator.DONE) start = 0
        input.setSelection(start, end)
        showKeyboard()
        showActionMode()
    }

    fun showKeyboard() {
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager ?: return
        imm.showSoftInput(this, 0)
    }

    // Floating Cut / Copy / Paste / Select all ----------------------------------------------------------------------------

    private fun showActionMode() {
        if (actionMode != null) {
            actionMode?.invalidateContentRect()
            return
        }
        actionMode = startActionMode(
            object : ActionMode.Callback2() {
                override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
                    menu.add(0, android.R.id.cut, 0, android.R.string.cut)
                    menu.add(0, android.R.id.copy, 1, android.R.string.copy)
                    menu.add(0, android.R.id.paste, 2, android.R.string.paste)
                    menu.add(0, android.R.id.selectAll, 3, android.R.string.selectAll)
                    if (onPictureFloat != null) menu.add(0, FLOAT_ITEM, 6, "Float on page").setContentDescription("Float the picture on the page")
                    if (onPicturePutBack != null) menu.add(0, PUT_BACK_ITEM, 6, "Put back in text").setContentDescription("Put the picture back in the text")
                    if (onComment != null && !floatingBar) menu.add(0, COMMENT_ITEM, 4, "Comment")
                    if (onImageAlt != null) menu.add(0, ALT_ITEM, 5, context.getString(com.notivelo.app.R.string.imageAlt_menu))
                    if (onOpenLink != null) menu.add(0, LINK_OPEN_ITEM, 6, context.getString(com.notivelo.app.R.string.link_open))
                    if (onLinkEditor != null) menu.add(0, LINK_EDIT_ITEM, 7, context.getString(com.notivelo.app.R.string.link_edit))
                    return true
                }

                override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
                    val has = input.selStart != input.selEnd
                    menu.findItem(android.R.id.cut)?.isVisible = has
                    menu.findItem(android.R.id.copy)?.isVisible = has
                    val picture = selectedPicture() != null
                    menu.findItem(FLOAT_ITEM)?.isVisible = picture && !pictureBox
                    menu.findItem(PUT_BACK_ITEM)?.isVisible = picture && pictureBox
                    menu.findItem(COMMENT_ITEM)?.isVisible = has
                    menu.findItem(ALT_ITEM)?.isVisible = selectedImageLine() != null
                    val onLink = selectedLink() != null
                    menu.findItem(LINK_OPEN_ITEM)?.isVisible = onLink
                    menu.findItem(LINK_EDIT_ITEM)?.isVisible = onLink
                    menu.removeGroup(SPELL_GROUP)
                    spellMenuIssue()?.suggestions?.forEachIndexed { i, w -> menu.add(SPELL_GROUP, SPELL_ITEM + i, 10 + i, w) }
                    return true
                }

                override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
                    val done = contextAction(item.itemId)
                    if (item.itemId != android.R.id.selectAll) mode.finish()
                    return done
                }

                override fun onDestroyActionMode(mode: ActionMode) {
                    actionMode = null
                }

                override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
                    val g = geo()
                    val a = g.caretRect(input.selStart)
                    val z = g.caretRect(input.selEnd)
                    outRect.set(
                        (min(a.left, z.left) + padX).toInt(), (a.top + padY).toInt(),
                        (max(a.left, z.left) + padX).toInt() + 1, (z.bottom + padY).toInt(),
                    )
                    // The formatting bar hangs over (or under) the selection: the Cut / Copy / Paste bar goes beyond it.
                    barShown?.let { b ->
                        val room = ((barHeightDp() + 6f) * d).toInt()
                        if (b.place.below) outRect.bottom += room else outRect.top -= room
                    }
                }
            },
            ActionMode.TYPE_FLOATING,
        )
    }

    private fun stopActionMode() {
        actionMode?.finish()
        actionMode = null
    }

    // Clipboard and context menu actions --------------------------------------------------------------------------------------

    private fun clipboard(): ClipboardManager? = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager

    fun doCopy(): Boolean {
        if (clipTaskLines(cut = false)) return true
        val data = input.engine.copy()
        if (data.text.isEmpty() && data.html.isEmpty()) return false
        clipboard()?.setPrimaryClip(ClipData.newHtmlText("Notivelo", data.text, data.html))
        return true
    }

    fun doCut(): Boolean {
        if (clipTaskLines(cut = true)) return true
        val data = input.engine.cut()
        input.refresh(false)
        if (data.text.isEmpty() && data.html.isEmpty()) return false
        clipboard()?.setPrimaryClip(ClipData.newHtmlText("Notivelo", data.text, data.html))
        return true
    }

    fun doPaste(plain: Boolean = false): Boolean {
        if (!plain && pasteTaskClip()) return true
        val clip = clipboard()?.primaryClip ?: return false
        if (clip.itemCount == 0) return false
        val item = clip.getItemAt(0)
        val uri = item.uri
        // A picture with no HTML beside it (a browser's Copy image may add its address as text): the picture, not the address (Mac audit #62).
        if (uri != null && clip.description.hasMimeType("image/*") && item.htmlText.isNullOrEmpty() && onPasteImage != null) {
            onPasteImage?.invoke(uri)
            return true
        }
        val text = item.coerceToText(context)?.toString().orEmpty()
        val html = if (plain) "" else item.htmlText.orEmpty()
        if (text.isEmpty() && html.isEmpty()) return false
        if (input.composing) input.engine.finishComposition()
        val done = input.engine.paste(html, text)
        input.refresh(false)
        return done
    }

    // Drops from other apps (split screen, Chromebooks): text, HTML and web addresses are pasted where they land, pictures and
    // files are uploaded there (Mac audit #30, #42). The view answers every drag itself, however often it was edited.
    override fun onDragEvent(event: android.view.DragEvent): Boolean {
        when (event.action) {
            android.view.DragEvent.ACTION_DRAG_STARTED -> {
                val desc = event.clipDescription ?: return false
                return desc.mimeTypeCount > 0
            }
            android.view.DragEvent.ACTION_DROP -> return dropClip(event)
        }
        return true
    }

    private fun dropClip(event: android.view.DragEvent): Boolean {
        val clip = event.clipData ?: return false
        if (clip.itemCount == 0) return false
        // Content from another app needs its grant to be read.
        activityOf(context)?.let { a -> try { a.requestDragAndDropPermissions(event) } catch (e: Exception) { } }
        if (!isFocused) requestFocus()
        placeCaretAt(event.x, event.y, titles = false)
        val item = clip.getItemAt(0)
        val html = item.htmlText.orEmpty()
        var text = item.text?.toString().orEmpty()
        val uri = item.uri
        if (html.isEmpty() && text.isEmpty() && uri != null) {
            val scheme = uri.scheme.orEmpty().lowercase()
            if (scheme == "http" || scheme == "https" || scheme == "mailto") {
                text = uri.toString()
            } else {
                val upload = onPasteImage ?: return false
                upload(uri)
                return true
            }
        }
        if (html.isEmpty() && text.isEmpty()) return false
        if (input.composing) input.engine.finishComposition()
        val done = input.engine.paste(html, text)
        input.refresh(false)
        onEdited?.invoke()
        return done
    }

    private fun activityOf(c: Context): android.app.Activity? {
        var x: Context? = c
        while (x is android.content.ContextWrapper) {
            if (x is android.app.Activity) return x
            x = x.baseContext
        }
        return null
    }

    /** `performContextMenuAction` and the floating menu: the engine's cut, copy, paste, select all, undo, redo. */
    fun contextAction(id: Int): Boolean = when (id) {
        android.R.id.selectAll -> input.sendChord("Mod+a").also { actionMode?.invalidateContentRect() } || true
        android.R.id.cut -> doCut()
        android.R.id.copy -> doCopy()
        android.R.id.paste -> doPaste()
        android.R.id.pasteAsPlainText -> doPaste(plain = true)
        COMMENT_ITEM -> onComment?.let { stopActionMode(); it(); true } ?: false
        FLOAT_ITEM, PUT_BACK_ITEM -> pictureAction(id)
        ALT_ITEM -> {
            val l = selectedImageLine()
            val cb = onImageAlt
            if (l != null && cb != null) {
                stopActionMode()
                cb(l.line.pos.toInt(), l.line.attrsJson?.let { BoxLayoutBuilder.jsonField(it, "alt") }.orEmpty())
                true
            } else {
                false
            }
        }
        LINK_OPEN_ITEM -> {
            val href = selectedLink()
            val cb = onOpenLink
            if (href != null && cb != null) {
                stopActionMode()
                cb(href)
                true
            } else {
                false
            }
        }
        LINK_EDIT_ITEM -> {
            stopActionMode()
            openLinkEditor()
        }
        in SPELL_ITEM until SPELL_ITEM + 5 -> replaceMisspelt(id - SPELL_ITEM)
        android.R.id.undo -> onPageUndo?.let { it(false); true } ?: input.engine.undo().also { input.refresh(false) }
        android.R.id.redo -> onPageUndo?.let { it(true); true } ?: input.engine.redo().also { input.refresh(false) }
        else -> false
    }

    // Keys ------------------------------------------------------------------------------------------------------------------

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean = handleKey(event) || super.onKeyDown(keyCode, event)

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean = super.onKeyUp(keyCode, event)

    /** A key down from the keyboard (hardware, or the IME's `sendKeyEvent`): clipboard chords, menu keys, caret keys, the engine's chords. */
    fun handleKey(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN) return false
        if (pictureKey(event)) return true
        val code = event.keyCode
        val ctrl = event.isCtrlPressed || event.isMetaPressed
        if (menuShown == null && pickDraw.isNotEmpty()) {
            val op = LinePicks.keyOp(code, ctrl, event.isAltPressed, event.isShiftPressed)
            if (op != null) {
                val done = LinePicks.run(input.engine, op) { data -> clipboard()?.setPrimaryClip(ClipData.newHtmlText("Notivelo", data.text, data.html)) }
                input.refresh(false)
                updatePicks()
                invalidate()
                if (done) return true
            }
        }
        if (ctrl && !event.isAltPressed) {
            val pageUndo = onPageUndo
            if (pageUndo != null) {
                when (code) {
                    KeyEvent.KEYCODE_Z -> { pageUndo(event.isShiftPressed); return true }
                    KeyEvent.KEYCODE_Y -> { pageUndo(true); return true }
                }
            }
            when (code) {
                KeyEvent.KEYCODE_K -> if (!event.isShiftPressed && onLinkEditor != null) return openLinkEditor()
                KeyEvent.KEYCODE_C -> return doCopy()
                KeyEvent.KEYCODE_X -> return doCut()
                KeyEvent.KEYCODE_V -> return doPaste(plain = event.isShiftPressed)
            }
        }
        if (menuShown != null && !ctrl && !event.isAltPressed && !event.isShiftPressed) {
            if (menuKeyDown(code)) return true
        }
        if (code == KeyEvent.KEYCODE_ESCAPE && (env.cut.isNotEmpty() || env.selecting || env.picked.isNotEmpty()) && taskModel != null) {
            // a pending cut is off; the picked lines are let go and the Task menu's selection mode ends
            if (env.cut.isNotEmpty()) taskModel?.cancelCut()
            if (env.selecting || env.picked.isNotEmpty()) taskModel?.clearPicks()
            return true
        }
        // Ctrl+Shift+A: every task line on the page (the Task menu's "Select all tasks on page")
        val pickPage = env.pageId
        if (code == KeyEvent.KEYCODE_A && ctrl && event.isShiftPressed && taskModel != null && pickPage != null) {
            val page: String = pickPage
            val all = env.tasks.values.filter { it.pageId == page && !it.locked }.map { it.id }
            if (all.isNotEmpty()) {
                taskModel?.pickAll(all, page)
                return true
            }
        }
        // Ctrl (or Alt) with Backspace or Delete: the word before or after the caret goes (the engine has no word keys; Mac audit #24).
        if ((code == KeyEvent.KEYCODE_DEL || code == KeyEvent.KEYCODE_FORWARD_DEL) && (ctrl || event.isAltPressed) && !event.isShiftPressed) {
            return deleteWord(code == KeyEvent.KEYCODE_FORWARD_DEL)
        }
        val chord = BoxInput.chordFor(code, event.metaState)
        val arrow = code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT || code == KeyEvent.KEYCODE_DPAD_UP || code == KeyEvent.KEYCODE_DPAD_DOWN
        if (arrow && !event.isAltPressed) return moveCaret(code, event)
        if (code == KeyEvent.KEYCODE_MOVE_HOME || code == KeyEvent.KEYCODE_MOVE_END) return moveCaret(code, event)
        if (chord != null) {
            val done = input.sendChord(chord)
            if (done || chord != "Tab" && chord != "Shift+Tab") return true
            // Tab with nothing for the engine to do: the next (or previous) box in reading order takes the keyboard (Mac audit #25);
            // with no host for that, focus moves on as usual.
            val out = onTabOut ?: return false
            out(chord == "Shift+Tab")
            return true
        }
        // Printable keys with no IME attached (some emulators and test rigs): type them.
        val u = event.unicodeChar
        // KeyEvent.isPrintingKey is false for Space (a separator), which must still type.
        if (u != 0 && !ctrl && !event.isAltPressed && (event.isPrintingKey || code == KeyEvent.KEYCODE_SPACE)) {
            input.commitText(String(Character.toChars(u)), 1)
            return true
        }
        return false
    }

    /** Arrow, Home and End keys: the caret moves by the layout (Shift extends, Ctrl goes by word). */
    private fun moveCaret(code: Int, event: KeyEvent): Boolean {
        val g = geo()
        val t = input.text
        val sel = input.render.view.selection
        val head = sel.head.toInt()
        val anchor = sel.anchor.toInt()
        val shift = event.isShiftPressed
        val word = event.isCtrlPressed
        val collapsed = anchor == head
        val lo = min(anchor, head)
        val hi = max(anchor, head)
        val target = when (code) {
            KeyEvent.KEYCODE_DPAD_LEFT -> when {
                !shift && !collapsed -> lo
                word -> wordBoundary(t, head, false)
                else -> prevChar(t, head)
            }
            KeyEvent.KEYCODE_DPAD_RIGHT -> when {
                !shift && !collapsed -> hi
                word -> wordBoundary(t, head, true)
                else -> nextChar(t, head)
            }
            KeyEvent.KEYCODE_DPAD_UP -> g.moveVertical(head, false)
            KeyEvent.KEYCODE_DPAD_DOWN -> g.moveVertical(head, true)
            KeyEvent.KEYCODE_MOVE_HOME -> g.lineAt(head)?.start ?: 0
            else -> g.lineAt(head)?.end ?: t.length
        }
        if (shift) input.setSelection(anchor, target) else input.setSelection(target, target)
        com.notivelo.app.data.BddHooks.trace { "key${KeyEvent.keyCodeToString(code).removePrefix("KEYCODE_")}:$head>$target>${input.render.view.selection.head}" }
        return true
    }

    /** Ctrl+Backspace / Ctrl+Delete: with no selection the word before (or after) the caret is selected, then deleted as Backspace does. */
    private fun deleteWord(forward: Boolean): Boolean {
        if (input.composing) input.finishComposingText()
        if (input.selStart == input.selEnd) {
            val head = input.selStart
            val to = wordBoundary(input.text, head, forward)
            if (to == head) return true
            input.setSelection(head, to)
        }
        input.sendChord("Backspace")
        onEdited?.invoke()
        return true
    }

    private fun prevChar(t: String, o: Int): Int {
        if (o <= 0) return 0
        var i = o - 1
        if (i > 0 && Character.isLowSurrogate(t[i]) && Character.isHighSurrogate(t[i - 1])) i--
        return i
    }

    private fun nextChar(t: String, o: Int): Int {
        if (o >= t.length) return t.length
        var i = o + 1
        if (i < t.length && Character.isHighSurrogate(t[i - 1]) && Character.isLowSurrogate(t[i])) i++
        return i
    }

    private fun wordBoundary(t: String, o: Int, forward: Boolean): Int {
        if (t.isEmpty()) return 0
        val bi = BreakIterator.getWordInstance()
        bi.setText(t)
        var r = if (forward) bi.following(min(o, t.length)) else bi.preceding(max(o, 0))
        if (r == BreakIterator.DONE) r = if (forward) t.length else 0
        return r
    }

    // The input method -----------------------------------------------------------------------------------------------------------

    override fun onCheckIsTextEditor(): Boolean = true

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
        outAttrs.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or
            InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
        outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_ENTER_ACTION or EditorInfo.IME_FLAG_NO_EXTRACT_UI
        outAttrs.initialSelStart = input.selStart
        outAttrs.initialSelEnd = input.selEnd
        outAttrs.initialCapsMode = capsMode(outAttrs.inputType)
        val c = BoxInputConnection(this)
        connection = c
        return c
    }

    internal fun capsMode(reqModes: Int): Int = TextUtils.getCapsMode(input.textBefore(64), input.textBefore(64).length, reqModes)

    internal fun inputState() = input

    /** The IME's `getExtractedText`. */
    internal fun extracted(request: ExtractedTextRequest?, flags: Int): ExtractedText {
        if (flags and InputConnection.GET_EXTRACTED_TEXT_MONITOR != 0) extractedRequest = request
        return ExtractedText().apply {
            text = input.text
            startOffset = 0
            partialStartOffset = -1
            partialEndOffset = -1
            selectionStart = input.selStart
            selectionEnd = input.selEnd
            this.flags = 0
        }
    }

    internal fun setCursorUpdates(mode: Int): Boolean {
        cursorUpdates = mode
        if (mode and InputConnection.CURSOR_UPDATE_IMMEDIATE != 0) sendCursorAnchor()
        return true
    }

    private fun sendCursorAnchor() {
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager ?: return
        val g = geo()
        val caret = g.caretRect(input.selEnd)
        val b = CursorAnchorInfo.Builder()
        b.setSelectionRange(input.selStart, input.selEnd)
        val m = input.render.view.marked
        if (m != null) b.setComposingText(m.from.toInt(), input.text.substring(m.from.toInt(), m.to.toInt()))
        b.setInsertionMarkerLocation(caret.left + padX, caret.top + padY, caret.bottom + padY - 4f * d, caret.bottom + padY, CursorAnchorInfo.FLAG_HAS_VISIBLE_REGION)
        val loc = IntArray(2)
        getLocationOnScreen(loc)
        val matrix = android.graphics.Matrix()
        matrix.setTranslate(loc[0].toFloat(), loc[1].toFloat())
        b.setMatrix(matrix)
        imm.updateCursorAnchorInfo(this, b.build())
    }

    /** `updateSelection` follows every change, the IME's own included; `restartInput` when text under a composition was swapped. */
    internal fun syncIme() {
        if (input.inBatch) return
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager ?: return
        if (!imm.isActive(this)) return
        imm.updateSelection(this, input.selStart, input.selEnd, input.composingStart.takeIf { input.composing } ?: -1, input.composingEnd.takeIf { input.composing } ?: -1)
        if (extractedRequest != null) imm.updateExtractedText(this, extractedRequest!!.token, extracted(extractedRequest, 0))
        if (cursorUpdates and InputConnection.CURSOR_UPDATE_MONITOR != 0) sendCursorAnchor()
    }

    private fun changed(prev: ViewRender, next: ViewRender, fromIme: Boolean) {
        val relayout = next.textRevision != prev.textRevision
        if (relayout) onEdited?.invoke()
        if (relayout) {
            spellIssues = emptyList()
            checkSpelling()
        }
        if (relayout) {
            val old = geometry?.height
            geometry = null
            val g = geo()
            if (old == null || old != g.height) requestLayout()
        }
        if (next.view.selection != prev.view.selection) {
            com.notivelo.app.data.BddHooks.trace { "sel${if (fromIme) "" else "!"}:${prev.view.selection.head}>${next.view.selection.head}" }
        }
        if (next.view.selection != prev.view.selection || relayout) onSelection?.invoke(next.view.selection.anchor.toInt(), next.view.selection.head.toInt())
        caretOn = true
        if (isFocused) {
            removeCallbacks(blink)
            postDelayed(blink, 530)
        }
        invalidate()
        if (!fromIme && prev.view.marked != null && next.view.marked == null) {
            (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.restartInput(this)
        } else {
            syncIme()
        }
        updateMenu()
        updateBar()
        updateTaskTitle()
        updatePicks()
        updateGrip()
        EditorFocus.publish(this)
        actionMode?.let { m ->
            if (next.view.selection.anchor == next.view.selection.head) stopActionMode() else m.invalidateContentRect()
        }
        // Only a caret that moved is followed: ticking a checklist item (or a task) draws the box again with the caret where it
        // was, and the page keeps its scroll (Devon, 1.99.615: a tick scrolled the page to the caret).
        if (isFocused && next.view.selection != prev.view.selection) {
            val c = geo().caretRect(next.view.selection.head.toInt())
            requestRectangleOnScreen(Rect(c.left.roundToInt(), (c.top - 8 * d).roundToInt(), c.left.roundToInt() + 2, (c.bottom + padY + 12 * d).roundToInt()), false)
        }
    }

    // The floating formatting bar ----------------------------------------------------------------------------------------------

    private fun barMaxWidthDp(): Float = resources.displayMetrics.widthPixels / d - 16f

    private fun barHeightDp(): Float = FloatingBar.size(FloatingBar.rows(barMaxWidthDp()), barMaxWidthDp()).second

    /** Text typed at the caret as if from the keyboard (input rules and menus apply): the ribbon's Link to page types `[[`. */
    fun typeText(t: String): Boolean {
        val done = input.commitText(t, 1)
        if (!isFocused) refocusAfterPopup()
        return done
    }

    /**
     * The ribbon's Divider: a typed "/" opens the slash menu and its Divider is picked, so the rule goes in as from the menu.
     * When the menu does not open here (the caret is inside a word) the "/" is taken back.
     */
    fun insertDivider(): Boolean {
        input.commitText("/", 1)
        if (input.engine.command("pickSlash", "{\"title\":\"Divider\"}")) {
            input.refresh(false)
            onEdited?.invoke()
            return true
        }
        input.sendChord("Backspace")
        return false
    }

    /** Run an engine command from a bar or ribbon button on the selection, then read the frame again and tell the page. */
    fun runFormat(name: String, args: String = "{}"): Boolean {
        if (input.composing) input.engine.finishComposition()
        val done = input.engine.command(name, args)
        input.refresh(false)
        onEdited?.invoke()
        return done
    }

    /** The selection is exactly one object line (a picture, a file card, a rule, a task line): no text to format (Mac audit #59). */
    private fun nodeSelected(): Boolean {
        val a = input.selStart
        val z = input.selEnd
        return a != z && geo().lines.any { it.layout == null && it.start == a && it.end == z }
    }

    /** Over a non-empty selection that is not in a code block (LOOK.md 4.6): work out where the bar goes and tell the host. */
    internal fun updateBar() {
        val cb = onBar ?: return
        val r = input.render
        val show = floatingBar && (isFocused || lookFocused) && input.selStart != input.selEnd && !r.active.inCode && !input.composing &&
            !nodeSelected()
        if (!show) {
            if (barShown != null) {
                barShown = null
                barSig = ""
                cb(null)
            }
            return
        }
        val g = geo()
        val a = g.caretRect(input.selStart)
        val z = g.caretRect(input.selEnd)
        val oneLine = a.top == z.top
        val left = if (oneLine) min(a.left, z.left) + padX else padX
        val right = if (oneLine) max(a.left, z.left) + padX else width - padX
        val maxW = barMaxWidthDp()
        val (bw, bh) = FloatingBar.size(FloatingBar.rows(maxW), maxW)
        val loc = IntArray(2)
        val frame = Rect()
        getLocationOnScreen(loc)
        getWindowVisibleDisplayFrame(frame)
        val place = FloatingBar.place(
            left, a.top + padY, right, z.bottom + padY, bw * d, bh * d, loc[0].toFloat(), loc[1].toFloat(),
            resources.displayMetrics.widthPixels.toFloat(), frame.top + 96f * d, 8f * d, 8f * d, 28f * d,
        )
        val sig = "${place.x},${place.y},${place.below}|" + r.active.marks.joinToString(",") { "${it.kind}${it.value}" } +
            "|${r.active.block}${r.active.headingLevel}${r.active.inQuote}"
        if (sig == barSig) return
        barSig = sig
        val spec = BarSpec(place, r.active, bw)
        barShown = spec
        cb(spec)
    }

    // The link editor -------------------------------------------------------------------------------------------------------------------

    /**
     * Open the link editor on the selection, or on the whole link around the caret (selected first, so the engine's `editLink` and
     * `unsetLink` work on it). The host places the card under the selection's last line from the [LinkRequest].
     */
    /** Ctrl+K opens the link editor here (text selected, or the caret in a link); with a bare caret the shell opens the palette (parity gap #28). */
    fun linkKeyWanted(): Boolean = onLinkEditor != null && LinkEdit.wantsKey(LinkEdit.prefill(input.render))

    fun openLinkEditor(): Boolean {
        val cb = onLinkEditor ?: return false
        if (input.composing) input.finishComposingText()
        val pre = LinkEdit.prefill(input.render)
        if (pre.widened) input.setSelection(pre.from, pre.to)
        val g = geo()
        val a = g.caretRect(pre.from)
        val z = g.caretRect(pre.to)
        cb(LinkRequest(pre, (a.left + padX).roundToInt(), (z.bottom + padY).roundToInt(), (a.top + padY).roundToInt()))
        return true
    }

    /** The editor's Apply (Enter): `editLink` with the two fields, then the keyboard comes back to the box. */
    fun applyLink(text: String, href: String) {
        onLinkEditor?.invoke(null)
        LinkEdit.apply(text, href)?.let { (n, a) -> runFormat(n, a) }
        refocusAfterPopup()
    }

    /** Remove link: the link's stretch is selected, `unsetLink` takes the mark off it. */
    fun removeLink() {
        onLinkEditor?.invoke(null)
        runFormat("unsetLink")
        refocusAfterPopup()
    }

    /** Escape, a tap outside or Back: close without applying. */
    fun cancelLinkEditor() {
        onLinkEditor?.invoke(null)
        refocusAfterPopup()
    }

    private fun refocusAfterPopup() {
        post {
            if (isAttachedToWindow) {
                requestFocus()
                showKeyboard()
            }
        }
    }

    // Menus -------------------------------------------------------------------------------------------------------------------------

    /** Whether a `[[` or `@` menu with rows is open (their highlight and Enter / Tab are this view's). */
    internal fun ownMenuOpen(): Boolean {
        val m = menuShown ?: return false
        return m.kind != SuggestionTrigger.SLASH && m.rows.isNotEmpty()
    }

    internal fun pickOwnHighlight(): Boolean {
        val m = menuShown ?: return false
        val h = m.highlighted ?: return false
        pickRow(h)
        return true
    }

    private fun menuKeyDown(code: Int): Boolean {
        val m = menuShown ?: return false
        val up = code == KeyEvent.KEYCODE_DPAD_UP
        val down = code == KeyEvent.KEYCODE_DPAD_DOWN
        if (m.kind == SuggestionTrigger.SLASH) {
            // The engine owns the slash menu's highlight and takes Enter, Tab and Escape itself.
            return when {
                up -> input.sendChord("ArrowUp")
                down -> input.sendChord("ArrowDown")
                code == KeyEvent.KEYCODE_ENTER || code == KeyEvent.KEYCODE_NUMPAD_ENTER -> pickViewSlashRow() || slashChord("Enter", m)
                code == KeyEvent.KEYCODE_TAB -> pickViewSlashRow() || slashChord("Tab", m)
                code == KeyEvent.KEYCODE_ESCAPE -> input.sendChord("Escape")
                else -> false
            }
        }
        if (m.rows.isEmpty()) return code == KeyEvent.KEYCODE_ESCAPE && dismissMenu()
        return when {
            up || down -> {
                menuHighlight = (menuHighlight + (if (down) 1 else m.rows.size - 1)) % m.rows.size
                updateMenu(force = true)
                true
            }
            code == KeyEvent.KEYCODE_ENTER || code == KeyEvent.KEYCODE_NUMPAD_ENTER || code == KeyEvent.KEYCODE_TAB -> {
                pickRow(menuHighlight)
                true
            }
            code == KeyEvent.KEYCODE_ESCAPE -> dismissMenu()
            else -> false
        }
    }

    private fun dismissMenu(): Boolean {
        val done = input.engine.dismissSuggestion()
        input.refresh(false)
        return done
    }

    /** Run row [i] of the open menu (a tap, Enter, Tab). */
    fun pickRow(i: Int) {
        val m = menuShown ?: return
        val row = m.rows.getOrNull(i) ?: return
        if (m.kind == SuggestionTrigger.PAGE_LINK) {
            Suggestions.createTitle(row)?.let { title ->
                createLinkedPage(title)
                return
            }
        }
        val (name, args) = Suggestions.pickCommand(m.kind, row)
        if (input.composing) input.engine.finishComposition()
        input.engine.command(name, args)
        input.refresh(false)
        // The engine only removes the typed "/image"; the pickers are the host's.
        if (m.kind == SuggestionTrigger.SLASH) mediaFor(row.id)
    }

    /**
     * `[[` › Create "title" (the web's `pickPage` for a new title): the typed `[[title` goes, the host makes a page beside this
     * one, then a link to it goes in where the `[[` was, with a space after it.
     */
    private fun createLinkedPage(title: String) {
        val s = input.render.suggestion ?: return
        val cb = onCreatePage ?: return
        if (input.composing) input.engine.finishComposition()
        val at = s.viewFrom.toInt()
        input.engine.replaceRange(at, s.viewTo.toInt(), "")
        input.engine.dismissSuggestion()
        input.refresh(false)
        onEdited?.invoke()
        cb(title) { pageId ->
            post {
                if (!isAttachedToWindow) return@post
                val o = at.coerceIn(0, input.text.length)
                input.setSelection(o, o)
                input.engine.command("insertPageLink", "{\"pageId\":${Suggestions.jsonString(pageId)}}")
                input.engine.insertText(" ")
                input.refresh(false)
                onEdited?.invoke()
            }
        }
    }

    private fun mediaFor(id: String?) {
        when (id) {
            "Image" -> onPickMedia?.invoke(false)
            "File attachment" -> onPickMedia?.invoke(true)
            // Link: the app's link editor at the caret, as the web's editLink (Mac audit #23).
            "Link" -> post { if (isAttachedToWindow) openLinkEditor() }
        }
    }

    /**
     * Enter or Tab (hardware or the software keyboard) on a slash row the view finishes: Image and File attachment open their pickers,
     * Link the link editor. Picked here as a tap does, not by the engine, which only removes the typed "/image" (Mac audit #23).
     */
    internal fun pickViewSlashRow(): Boolean {
        val m = menuShown ?: return false
        if (m.kind != SuggestionTrigger.SLASH || input.composing) return false
        val h = m.highlighted ?: return false
        val id = m.rows.getOrNull(h)?.id ?: return false
        if (id != "Image" && id != "File attachment" && id != "Link") return false
        pickRow(h)
        return true
    }

    /** Enter or Tab on the slash menu: the engine runs the highlighted item; Image and File attachment then open their pickers. */
    private fun slashChord(chord: String, m: MenuModel): Boolean {
        val id = m.highlighted?.let { m.rows.getOrNull(it)?.id }
        val done = input.sendChord(chord)
        if (done) mediaFor(id)
        return done
    }

    /** Read the engine's open suggestion and hand the popup its model (or null when none). */
    fun updateMenu(force: Boolean = false) {
        val s = input.render.suggestion
        if (s == null || !(isFocused || lookFocused)) {
            if (menuShown != null || force) {
                menuShown = null
                lastMenuSig = ""
                onMenu?.invoke(null)
            }
            return
        }
        val key = "${s.trigger}|${s.query}"
        if (key != menuKey) {
            menuKey = key
            menuHighlight = 0
        }
        val g = geo()
        val caret = g.caretRect(min(s.viewFrom.toInt(), input.text.length))
        val loc = IntArray(2)
        val frame = Rect()
        getLocationOnScreen(loc)
        getWindowVisibleDisplayFrame(frame)
        val top = caret.top + padY
        val bottom = caret.bottom + padY
        // The look scenes have no window: room below.
        val above = if (lookFocused) 0f else (loc[1] + top) - frame.top
        val below = if (lookFocused) 100000f else frame.bottom - (loc[1] + bottom)
        val model = Suggestions.model(s, pages, people, menuHighlight, caret.left + padX, top, bottom, above, below)
        if (model == null) {
            if (menuShown != null) {
                menuShown = null
                lastMenuSig = ""
                onMenu?.invoke(null)
            }
            return
        }
        val sig = key + "|" + model.highlighted + "|" + model.rows.joinToString(",") { it.id } + "|" + model.caretX.roundToInt() + "," + model.caretBottom.roundToInt()
        if (!force && sig == lastMenuSig) return
        lastMenuSig = sig
        menuShown = model
        onMenu?.invoke(model)
    }

    // Lifecycle --------------------------------------------------------------------------------------------------------------------------

    override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
        super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
        removeCallbacks(blink)
        if (gainFocus) {
            caretOn = true
            postDelayed(blink, 530)
            input.refresh(false)
        } else {
            // Losing focus ends an open composition (EDITOR.md 10.2).
            if (input.composing) input.finishComposingText()
            stopActionMode()
            updateMenu(force = true)
            updateBar()
        }
        invalidate()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (!lookFocused) EditorFocus.attach(this)
        if (!lookFocused && speller == null) {
            speller = BoxSpellChecker(context) { rev, list ->
                if (rev == input.render.textRevision.toLong()) {
                    spellIssues = list
                    invalidate()
                }
            }
            checkSpelling()
        }
        // Pictures finishing their load change the lines' heights: lay out again.
        unlistenMedia = env.media?.addListener {
            builtRevision = null
            requestLayout()
            invalidate()
        }
        // The drops hang under the last line, past the box: do not clip them to the box's parents.
        var p = parent
        var n = 0
        while (p is ViewGroup && n < 3) {
            p.clipChildren = false
            p = p.parent
            n++
        }
    }

    override fun onDetachedFromWindow() {
        EditorFocus.detach(this)
        speller?.close()
        speller = null
        spellIssues = emptyList()
        unlistenMedia?.invoke()
        unlistenMedia = null
        removeCallbacks(blink)
        stopActionMode()
        super.onDetachedFromWindow()
    }
}

/** An object line's one character in the view text (a picture, a rule, a task line). */
private val OBJECT_CHAR = Char(0xFFFC).toString()

/** The selection menu's Comment item (tablets). */
private const val COMMENT_ITEM = 0x4e0c01
private const val ALT_ITEM = 0x4e0c02

/** The selection menu's Open link and Edit link (the selection is a whole link). */
private const val LINK_OPEN_ITEM = 0x4e0c03
private const val LINK_EDIT_ITEM = 0x4e0c04

/** The selection menu's spelling suggestions (up to 5). */
private const val SPELL_GROUP = 0x4e0c10
private const val SPELL_ITEM = 0x4e0c20
