package com.notivelo.app.ui.page

import com.notivelo.app.data.assigneeOf
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import kotlin.math.roundToInt
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.InkShape
import com.notivelo.app.data.PageStatus
import com.notivelo.app.data.SaveState
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.edit.BoxEditor
import com.notivelo.app.edit.BlockDrag
import com.notivelo.app.edit.EditContext
import com.notivelo.app.edit.LocalEditContext
import com.notivelo.app.edit.LocalPageActions
import com.notivelo.app.edit.PageChoice
import com.notivelo.app.ink.CoreSelectGeom
import com.notivelo.app.ink.InkBar
import com.notivelo.app.ink.InkOp
import com.notivelo.app.ink.InkSelectLive
import com.notivelo.app.ink.LocalInkPick
import com.notivelo.app.ink.drawInkSelection
import com.notivelo.app.ink.drawInkTransformed
import com.notivelo.app.ink.inkSelectInput
import com.notivelo.app.ink.InkLive
import com.notivelo.app.ink.InkPick
import com.notivelo.app.ink.InkSettings
import com.notivelo.app.ink.drawLiveInk
import com.notivelo.app.ink.inkInput
import com.notivelo.app.media.LocalMedia
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPagePalette
import com.notivelo.app.look.PagePalettes
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.pages.canEditPage
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.tappable
import com.notivelo.app.edit.EditingBox
import com.notivelo.core.BoxContent
import com.notivelo.core.ContentNode
import com.notivelo.core.NodeKind
import com.notivelo.core.PageMeta
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.layout.onSizeChanged

/**
 * A page open on screen (LOOK.md 4.5): the bar, then the title and "Edited" line over the canvas: boxes at their saved
 * places on a surface that scrolls both ways (tablets), or stacked in reading order (phones). Read-only: the content is
 * what the core returned for the page (`PageInfo.content`, `LivePage.info`), and a remote change redraws it.
 */
@Composable
fun PageScreen(
    state: AppState,
    meta: PageMeta,
    index: TreeIndex,
    phone: Boolean,
    modifier: Modifier = Modifier,
    scrollPx: Int = 0,
) {
    val chrome = pal()
    val p = pagePalette(state)
    val view = state.page?.takeIf { it.pageId == meta.id }
    val onThisPage = state.tasks.filter { it.pageId == meta.id }.map { it.id }.toSet()
    val taskCount = state.tasks.count { !it.done && (it.pageId == meta.id || it.parentId in onThisPage) }
    // A page that can't be shown (no access any more, the web's "Page not found") has only its message: no Saved, Tasks,
    // Comments or Share (Mac audit #72).
    val missing = view?.status == PageStatus.NoAccess
    Column(modifier.fillMaxSize().background(p.bg)) {
        if (!missing) PageBar(state, meta, index, phone, taskCount, SaveState.of(view?.status ?: PageStatus.Connecting, view?.unsent ?: 0, state.syncOffline || state.offlineStart), p, view?.canUndo == true, view?.canRedo == true)
        val info = view?.info
        val actions = LocalPageActions.current
        // Draw mode needs a live page (the stored copy can't take strokes).
        val drawOk = info != null && !state.preview
        // A page you can only view (its workspace, notebook or share) opens read-only: no typing, title, icon, drawing or templates.
        val canType = state.canEditPage(meta.id)
        if (drawOk && canType && state.ink.open) InkBar(state.ink, p, actions::setInk, actions::toggleDraw, pick = view?.inkPick ?: InkPick.None, onOp = actions::inkApply)
        val inkNow = if (drawOk && canType) state.ink else state.ink.copy(open = false)
        val today = LocalToday.current
        val media = LocalMedia.current
        val tm = state.taskModel
        val hideDone = meta.id in com.notivelo.app.ui.palette.LocalShellUi.current.hideDoneTasks
        val env = remember(p, phone, state.tasks, state.tree, state.user, today, media, tm, meta.id, state.preview, hideDone, state.tags, state.tagsBy, state.membersBy, state.members, state.namedPeople) {
            PageEnv(
                palette = p, phone = phone,
                tasks = state.tasks.associateBy { it.id },
                pageTitles = state.otherPageTitles + (state.tree?.pages?.associate { it.id to it.title.ifEmpty { "Untitled" } } ?: emptyMap()),
                meId = state.user?.id, meName = state.user?.name ?: "", meColor = state.user?.color ?: "#6366f1",
                today = today, media = media,
                cut = tm.cut, picked = tm.picks(meta.id).toSet(), pageId = meta.id, taskModel = tm.supported && !state.preview && !meta.locked,
                selecting = tm.selectMode(meta.id), hideDone = hideDone,
                tags = (state.tagsBy.values.flatten() + state.tags).distinctBy { it.id },
                assignees = state.tasks.associate { it.id to state.assigneeOf(it) },
            )
        }
        // Entering the Task menu's "Select tasks" suspends editing: the box being edited closes (no caret, no selected title, no
        // keyboard), so every task line is drawn read-only with its select box. Done selecting: a tap edits again as usual.
        val selectingNow = env.selecting
        LaunchedEffect(selectingNow) { if (selectingNow && view?.editing != null) actions.stopEditing() }
        val sub = "Edited ${relativeTime(meta.updatedAt, LocalNow.current)}" + if (state.preview) " by you" else ""
        val tint = info?.settings?.color ?: "none"
        val page = if (tint == "none") p else PagePalettes.tinted(p, tint)
        val envTinted = if (page === p) env else env.with(page)
        // Find in page (PageFind.kt): the matches in reading order, the current one marked and scrolled into view.
        val findOpen = PageFind.open
        val findQuery = PageFind.query
        val findMatches = remember(findOpen, findQuery, info?.boxes, info?.content, envTinted) {
            if (!findOpen || info == null) emptyList() else pageMatches(info.boxes, info.content, findQuery, envTinted)
        }
        LaunchedEffect(findMatches.size, findOpen) {
            PageFind.count = findMatches.size
            if (PageFind.index >= findMatches.size) PageFind.index = maxOf(0, findMatches.size - 1)
        }
        val findIndex = PageFind.index
        val findCurrent = findMatches.getOrNull(findIndex)
        val findMarks = remember(findOpen, findQuery, findCurrent, findIndex) {
            if (findOpen && findQuery.isNotBlank()) FindMarks(findQuery, findCurrent, findIndex) else null
        }
        DisposableEffect(meta.id) { onDispose { PageFind.close() } }
        // The box being edited draws no marks: the find bar ends editing (as the web's find runs over the drawn page).
        LaunchedEffect(findOpen) { if (findOpen && view?.editing != null) actions.stopEditing() }
        val choices = remember(state.tree) {
            state.tree?.pages.orEmpty().filter { !it.locked && it.id != meta.id }.map { pg ->
                val sec = index.section(pg.sectionId)
                val nb = sec?.let { index.notebookOf(it) }
                PageChoice(pg.id, pg.title, listOfNotNull(nb?.name, sec?.name).joinToString(" / "))
            }
        }
        val editCtx = remember(view?.editing, choices, state.members, info, view?.rev, view?.pictures) {
            EditContext(view?.editing, choices, state.members, info, view?.pictures.orEmpty(), info?.boxes.orEmpty())
        }
        val ruled = BoxGeom.ruled(info?.settings?.rules)
        // Selected boxes (BoxSelection.kt): per page; editing a box or a change that removes boxes updates it.
        val selection = remember(meta.id) { BoxSelection() }
        LaunchedEffect(info?.boxes) { selection.keepOnly(info?.boxes.orEmpty().map { it.id }.toSet()) }
        LaunchedEffect(view?.editing?.boxId) { if (view?.editing != null) selection.clear() }
        // "Start with a template, or just type" on a new, empty live page (Templates.kt).
        val showPicker = drawOk && canType && !meta.locked && info != null && PageTemplates.pageIsEmpty(info.boxes, info.content)
        val picker: (@Composable () -> Unit)? = if (showPicker) {
            { TemplatePicker(state.workspaceId, meta.sectionId, state.tree?.sections.orEmpty(), page, actions) }
        } else {
            null
        }
        // The page side panel (PagePanel.kt: Tasks on this page / Comments): tablets beside the canvas, phones a sheet over its foot.
        LaunchedEffect(meta.id, drawOk) {
            PageComments.show(meta.id)
            PageComments.actions = actions
            if (drawOk && !meta.locked) actions.comments(CommentOp.Load(meta.id))
        }
        val panelOk = !meta.locked && PageComments.panel != null
        Row(Modifier.weight(1f).fillMaxWidth()) {
        Box(Modifier.weight(1f).fillMaxHeight().background(page.bg)) {
          val followCtx = remember(view?.reveal, view?.following) { FollowCtx(view?.reveal, view?.following != null, actions::stopFollowing) }
          CompositionLocalProvider(LocalFollow provides followCtx, LocalEditContext provides editCtx, LocalBoxSelection provides (if (drawOk && !state.preview) selection else null), LocalInkPick provides (view?.inkPick ?: InkPick.None), LocalCanType provides canType, LocalPageFind provides findMarks, LocalTaskMenuState provides state) {
            when {
                meta.locked && !state.extras.unlocked -> com.notivelo.app.ui.workspace.LockedPageGate(state, actions, meta.title, page)
                view?.status == PageStatus.NoAccess -> com.notivelo.app.ui.share.NoAccessMessage(state, actions, meta.id, "You no longer have access to this page.", page)
                phone -> PhoneCanvas(meta, sub, PageLayout.withDefault(info?.boxes.orEmpty(), info?.content.orEmpty()), info?.content.orEmpty(), view?.ink.orEmpty(), info?.settings?.rules ?: "none", envTinted, scrollPx, view?.editing?.boxId, view?.info != null && !state.preview, inkNow, view?.rev ?: 0, picker)
                else -> TabletCanvas(meta, sub, PageLayout.withDefault(info?.boxes.orEmpty(), info?.content.orEmpty()), info?.content.orEmpty(), view?.ink.orEmpty(), info?.settings?.rules ?: "none", envTinted, scrollPx, ruled, view?.rev ?: 0, inkNow, picker)
            }
          }
          view?.following?.let { f -> FollowChip(f, actions::stopFollowing, Modifier.align(Alignment.TopCenter).padding(top = 8.dp)) }
          if (findOpen && info != null && !(meta.locked && !state.extras.unlocked)) PageFindBar(chrome, phone, Modifier.align(Alignment.TopEnd))
          // The note's selection of task lines and the task model's Undo toast (TaskModelUi.kt).
          if (drawOk && !meta.locked) NoteTaskLayer(state, actions, meta.id, phone, Modifier.align(Alignment.BottomCenter).padding(bottom = if (phone && panelOk) 56.dp else 0.dp))
          if (phone && panelOk) PageSidePanel(state, meta, true, p, actions, Modifier.align(Alignment.BottomCenter))
        }
        if (!phone && panelOk) PageSidePanel(state, meta, false, p, actions)
        }
        // Page options › Version history (VersionHistory.kt).
        VersionHistoryDialog(env, state.members, drawOk && canType, p, actions)
        PageExportEffect()
        PageExportPdfEffect()
        // "Linked from N pages" (Backlinks.kt): live pages only.
        if (drawOk && !meta.locked) {
            BacklinksBar(meta.id, state.tree?.pages?.maxOfOrNull { it.updatedAt } ?: "", page, actions)
        }
    }
}

/** A page drawn from its saved document with nothing to edit (a page in the Trash): the live page's canvas with no pen, no box editing and no picker. */
@Composable
internal fun ReadOnlyCanvas(state: AppState, meta: PageMeta, info: com.notivelo.core.PageInfo, phone: Boolean, scrollPx: Int = 0) {
    val p = LocalPagePalette.current
    val today = LocalToday.current
    val media = LocalMedia.current
    val tint = info.settings.color
    val page = if (tint == "none") p else PagePalettes.tinted(p, tint)
    val env = remember(page, phone, state.tasks, state.tree, today, media, state.membersBy, state.members, state.namedPeople) {
        PageEnv(
            palette = page, phone = phone, tasks = state.tasks.associateBy { it.id },
            pageTitles = state.otherPageTitles + (state.tree?.pages?.associate { it.id to it.title.ifEmpty { "Untitled" } } ?: emptyMap()),
            meId = state.user?.id, meName = state.user?.name ?: "", meColor = state.user?.color ?: "#6366f1", today = today, media = media,
            assignees = state.tasks.associate { it.id to state.assigneeOf(it) },
        )
    }
    val boxes = PageLayout.withDefault(info.boxes, info.content)
    val closed = InkSettings()
    CompositionLocalProvider(LocalPageActions provides com.notivelo.app.data.NoActions, LocalEditContext provides EditContext(null, emptyList(), emptyList(), info), LocalBoxSelection provides null, LocalCanType provides false) {
        Box(Modifier.fillMaxSize().background(page.bg)) {
            val sub = "In the Trash"
            if (phone) PhoneCanvas(meta, sub, boxes, info.content, emptyList(), info.settings.rules, env, scrollPx, null, false, closed, 0, null)
            else TabletCanvas(meta, sub, boxes, info.content, emptyList(), info.settings.rules, env, scrollPx, BoxGeom.ruled(info.settings.rules), 0, closed, null)
        }
    }
}

@Composable
private fun pagePalette(state: AppState): Palette = LocalPagePalette.current

@Composable
private fun Message(text: String, p: Palette) {
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        WText(text, 14f, p.textMuted, lineHeight = 1.5f, maxLines = 3)
    }
}

// Bar ----------------------------------------------------------------------------------------------------------------

@Composable
private fun PageBar(state: AppState, meta: PageMeta, index: TreeIndex, phone: Boolean, taskCount: Int, save: SaveState, p: Palette, canUndo: Boolean, canRedo: Boolean) {
    val actions = LocalPageActions.current
    val people = state.page?.takeIf { it.pageId == meta.id }?.people.orEmpty()
    val following = state.page?.takeIf { it.pageId == meta.id }?.following
    val section = index.section(meta.sectionId)
    val notebook = section?.let { index.notebookOf(it) }
    Row(
        Modifier
            .fillMaxWidth()
            .height(if (phone) 44.dp else 48.dp)
            .background(p.bg.copy(alpha = 0.88f))
            .then(if (phone) Modifier else Modifier.hairline(p.border))
            .padding(start = if (phone) 16.dp else 20.dp, end = if (phone) 8.dp else 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(if (phone) 12.dp else 6.dp),
    ) {
        if (phone) {
            Spacer(Modifier.weight(1f))
            // Phones show it only when something is up (nothing when saved).
            PresenceStack(people, 3, p, following = following, onFollow = actions::follow)
            if (!state.preview && save != SaveState.Saved) SaveIndicator(save, p)
            if (state.page?.info != null && !state.preview && state.canEditPage(meta.id)) {
                Box(Modifier.testTag("page-draw").size(32.dp).tappable { actions.toggleDraw() }, contentAlignment = Alignment.Center) {
                    LIcon(Ic.pen, 18.dp, if (state.ink.open) p.accent else p.text2)
                }
            }
            Box(Modifier.testTag("page-undo").size(32.dp).alpha(if (canUndo) 1f else 0.4f).then(if (canUndo) Modifier.tappable { actions.undoPage() } else Modifier), contentAlignment = Alignment.Center) { LIcon(Ic.undo2, 18.dp, p.text2) }
            Box(Modifier.testTag("page-redo").size(32.dp).alpha(if (canRedo) 1f else 0.4f).then(if (canRedo) Modifier.tappable { actions.redoPage() } else Modifier), contentAlignment = Alignment.Center) { LIcon(Ic.redo2, 18.dp, p.text2) }
            // The page's ⋯ menu ("Page options"): on phones the note's Task menu comes first (the web's phone menu; phones have no ribbon).
            PageOptionsButton(meta.id, !state.preview && (state.page?.info != null || meta.locked), p, actions, state, tasksFor = state.takeIf { !meta.locked })
        } else {
            if (notebook != null) {
                Box(Modifier.size(8.dp).background(parseHex(notebook.color), CircleShape))
                WText(notebook.name, 13f, p.text2, lineHeight = 1.5f)
                LIcon(Ic.chevronRight, 14.dp, p.textMuted)
            }
            if (section != null) WText(section.name, 13f, p.text2, lineHeight = 1.5f)
            Spacer(Modifier.weight(1f))
            PresenceStack(people, 4, p, following = following, onFollow = actions::follow)
            SaveIndicator(save, p)
        }
        IconWithBadge(Ic.listTodo, taskCount, p, Modifier.testTag("page-tasks-button").semantics { stateDescription = "$taskCount" }.tappable { PageComments.panel = if (PageComments.panel == "tasks") null else "tasks" })
        IconWithBadge(Ic.messageSquare, PageComments.openCount, p, Modifier.testTag("page-comments-button").tappable { PageComments.panel = if (PageComments.panel == "comments") null else "comments" })
        Row(
            Modifier.height(28.dp).background(p.bgElevated, RoundedCornerShape(8.dp)).border(1.dp, p.border, RoundedCornerShape(8.dp)).padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            LIcon(Ic.userPlus, 14.dp, p.text)
            WText("Share", 13f, p.text, weight = 500, lineHeight = 1f)
        }
        PageOptionsButton(meta.id, !state.preview && (state.page?.info != null || meta.locked), p, actions, state)
    }
}

/** "Saved / Saving… / Connecting… / Offline" (Apple's page bar, `collabStatus`). */
@Composable
internal fun SaveIndicator(save: SaveState, p: Palette, modifier: Modifier = Modifier) {
    val icon = when (save) {
        SaveState.Saved -> Ic.check
        SaveState.Offline -> Ic.circleCheck
        else -> Ic.clock
    }
    Row(modifier.padding(horizontal = 6.dp).testTag("save-state"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        // LOOK.md: offline is the warn colour 65 % into the text colour.
        val color = if (save == SaveState.Offline) androidx.compose.ui.graphics.lerp(p.text, p.warn, 0.65f) else p.text2
        LIcon(icon, 14.dp, color)
        WText(save.label, 12f, color, lineHeight = 1.3f)
    }
}

@Composable
private fun IconWithBadge(icon: Int, badge: Int, p: Palette, modifier: Modifier = Modifier) {
    Box(modifier.size(32.dp), contentAlignment = Alignment.Center) {
        LIcon(icon, 18.dp, p.text2)
        if (badge > 0) {
            Box(
                Modifier.align(Alignment.TopEnd).offset(x = 2.dp, y = (-1).dp).defaultMinSize(minWidth = 16.dp, minHeight = 16.dp).background(p.accentSolid, RoundedCornerShape(50)).padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) { WText("$badge", 10f, Color.White, weight = 600, lineHeight = 1f) }
        }
    }
}

// Header -------------------------------------------------------------------------------------------------------------

@Composable
private fun PageHeader(meta: PageMeta, sub: String, p: Palette, phone: Boolean, modifier: Modifier = Modifier, firstBox: String? = null) {
    val icon = meta.icon?.takeIf { it.isNotEmpty() }
    val titleSize = if (phone) 28f else 36f
    // A live page (the box selection is offered only there) you can edit lets you rename it and change its icon (PageTitle.kt).
    val canType = LocalCanType.current
    val editable = LocalBoxSelection.current != null && canType && !meta.locked
    val actions = LocalPageActions.current
    var titleFocused by remember { mutableStateOf(false) }
    var picker by remember { mutableStateOf(false) }
    val density = LocalDensity.current
    Column(modifier) {
        Box {
            if (icon != null) {
                val size = if (phone) 44f else 56f
                Box(
                    Modifier.height((size * 1.1f + 4f).dp).then(if (editable) Modifier.tappable { picker = !picker } else Modifier).testTag("page-icon"),
                    contentAlignment = Alignment.TopStart,
                ) {
                    Text(icon, fontSize = size.sp, lineHeight = (size * 1.1f).sp, maxLines = 1, softWrap = false, overflow = TextOverflow.Clip)
                }
            } else {
                // "Add icon": always on phones (not on a page you can only view); on tablets (no hover) while the title is being edited.
                val showAdd = (phone && canType) || (editable && (titleFocused || picker))
                Row(
                    Modifier.height((if (phone) 44 else 28).dp).then(if (editable) Modifier.tappable { picker = !picker } else Modifier).testTag("page-add-icon"),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (showAdd) {
                        LIcon(Ic.faceSlightlySmilingPlus, 15.dp, p.textMuted)
                        Spacer(Modifier.width(8.dp))
                        WText("Add icon", 13f, p.textMuted, weight = 500, lineHeight = 1.3f)
                    }
                }
            }
            if (editable && picker) {
                val y = with(density) { ((if (icon != null) (if (phone) 44f else 56f) * 1.1f + 4f else if (phone) 44f else 28f) + 6f).dp.roundToPx() }
                IconPickerPopup(y, icon != null, p, phone, { chosen ->
                    picker = false
                    actions.setPageIcon(meta.id, chosen)
                }, { picker = false })
            }
        }
        Spacer(Modifier.height(4.dp))
        if (editable) {
            // Enter in the title goes into the page (the web's TitleInput onEnter: the editor takes the caret): the first box in
            // reading order is edited; a page with no box keeps the page open with no field focused.
            PageTitleField(
                meta.title, titleSize, p, { t -> actions.renamePage(meta.id, t) }, { f -> titleFocused = f },
                onEnter = firstBox?.let { id -> { actions.startEditing(id) } },
            )
        } else {
            Text(
                text = meta.title.ifEmpty { "Untitled" },
                color = if (meta.title.isEmpty()) p.borderStrong else p.text,
                style = WebType.style(titleSize, 700, 1.2f, -0.025f),
                modifier = Modifier.heightIn(min = (titleSize * 1.2f).dp),
            )
        }
        Spacer(Modifier.height(6.dp))
        WText(sub, 12.5f, p.textMuted, Modifier.height(18.75.dp), lineHeight = 1.5f)
    }
}

// Tablet canvas --------------------------------------------------------------------------------------------------------

@Composable
private fun TabletCanvas(
    meta: PageMeta, sub: String, boxes: List<com.notivelo.core.PageBox>, content: List<BoxContent>,
    ink: List<InkShape>, rules: String, env: PageEnv, scrollPx: Int, ruled: Boolean, rev: Int, inkSettings: InkSettings,
    picker: (@Composable () -> Unit)?,
) {
    val p = env.palette
    val liveInk = remember { InkLive() }
    val pick = LocalInkPick.current
    val selLive = remember { InkSelectLive() }
    val pickSet = remember(pick) { pick.ids.toSet() }
    LaunchedEffect(rev) { liveInk.clear(); selLive.clear() }
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val visibleW = maxWidth
        val visibleH = maxHeight
        val hasIcon = !meta.icon.isNullOrEmpty()
        val laidOut = remember(boxes, visibleW, hasIcon) { PageLayout.place(boxes, visibleW.value, hasIcon) }
        val squeezed = remember(boxes, visibleW) { PageLayout.squeezed(boxes, visibleW.value) }
        // A drag or resize shows at once; the core's write comes back as a new page (rev) and replaces it.
        var drag by remember { mutableStateOf<BoxDrag?>(null) }
        LaunchedEffect(rev) { drag = null }
        val shownDrag = drag
        val editingId = LocalEditContext.current.editing?.boxId
        val placed = if (shownDrag == null) laidOut else laidOut.map {
            if (it.id == shownDrag.id) it.copy(x = PageLayout.ORIGIN_X + shownDrag.x.toFloat(), y = PageLayout.ORIGIN_Y + PageLayout.iconShift(hasIcon, false) + shownDrag.y.toFloat(), width = shownDrag.w.toFloat()) else it
        }
        val byId = remember(content) { content.associateBy { it.boxId ?: "default" } }
        val oy = PageLayout.ORIGIN_Y + PageLayout.iconShift(hasIcon, false)
        // Picture boxes (images phase B) are as wide as their picture; the edited one keeps its picture where it was drawn.
        val pictureIds = LocalEditContext.current.pictures
        val placedById = laidOut.associateBy { it.id }
        val shown = if (pictureIds.isEmpty()) placed else placed.map { b ->
            if (b.id !in pictureIds) return@map b
            val n = byId[b.id]?.nodes?.let { pictureNode(it) }?.second
            val natural = n?.str("src")?.let { env.media?.peek(it) }?.naturalW?.toDouble()
            val w = PictureBox.widthDp(n?.num("width"), natural, b.width.toDouble()).toFloat()
            if (b.id == editingId) {
                val (ex, ey, ew) = PictureBox.editedPlace(b.x, b.y, w, PageLayout.BOX_PAD_X, PageLayout.BOX_PAD_Y)
                b.copy(x = ex, y = ey, width = ew)
            } else {
                b.copy(width = w)
            }
        }
        val scroll = rememberScrollState(scrollPx)
        val h = rememberScrollState()
        FollowScroll(scroll, with(density) { visibleH.roundToPx() }) { id -> placed.firstOrNull { it.id == id }?.let { with(density) { it.y.dp.roundToPx() } } }
        val ruleColor = PagePalettes.rule(p)
        val pens = ink.filter { !it.highlighter }
        val glows = ink.filter { it.highlighter }
        val actions = LocalPageActions.current
        val density1 = density.density
        val editingNow by rememberUpdatedState(editingId)
        val ruledNow by rememberUpdatedState(ruled)
        val drawingNow by rememberUpdatedState(inkSettings.open)
        val selection = LocalBoxSelection.current
        val selNow by rememberUpdatedState(selection)
        val canTypeHere = LocalCanType.current
        CanvasSurface(
            placed = shown, squeezed = squeezed, visibleW = visibleW, visibleH = visibleH, hasIcon = hasIcon, editingId = editingId,
            modifier = Modifier
                .boxSelectionKeys(selection, actions, boxes, ruled)
                .verticalScroll(scroll)
                .horizontalScroll(h)
                .pointerInput(Unit) {
                    detectTapGestures(
                        onLongPress = { o ->
                            // Empty canvas, long press: Paste / New text box here (the web's right-click menu).
                            val sel = selNow
                            val xDp = o.x / density1
                            val yDp = o.y / density1
                            if (sel != null && !drawingNow && yDp >= oy) {
                                if (editingNow != null) actions.stopEditing()
                                val (bx, by) = BoxGeom.atClick((xDp - PageLayout.ORIGIN_X).toDouble(), (yDp - oy).toDouble(), ruledNow)
                                sel.longPressCanvas(bx, by, (o.x - h.value).toInt(), (o.y - scroll.value).toInt())
                            }
                        },
                    ) { o ->
                        // Empty canvas: a box is made there (the web's click-to-create), in the same tap that ends editing (Mac audit #29).
                        val xDp = o.x / density1
                        val yDp = o.y / density1
                        val sel = selNow
                        if (sel != null && sel.active) {
                            // Boxes selected or a menu open: the tap only clears them.
                            sel.clear()
                        } else if (drawingNow) {
                            // A finger that does not draw: nothing is made (the bar stays open until a box is tapped).
                        } else if (yDp < oy) {
                            actions.stopEditing()
                        } else {
                            val (bx, by) = BoxGeom.atClick((xDp - PageLayout.ORIGIN_X).toDouble(), (yDp - oy).toDouble(), ruledNow)
                            actions.createBox(bx, by)
                        }
                    }
                }
                .inkInput(inkSettings, liveInk, PageLayout.ORIGIN_X, oy, actions::addInkStroke, actions::eraseInk)
                .inkSelectInput(inkSettings, pick, selLive, CoreSelectGeom, PageLayout.ORIGIN_X, oy, actions::inkLasso, actions::inkTap) { m -> actions.inkApply(InkOp.Transform(m)) }
                .drawBehind { drawRules(rules, oy, ruleColor) }
                .drawWithContent {
                    val mtx = selLive.matrix
                    val hide = if (mtx != null) pickSet else emptySet()
                    drawInk(glows, PageLayout.ORIGIN_X, oy, hide)
                    drawContent()
                    drawInk(pens, PageLayout.ORIGIN_X, oy, hide)
                    if (mtx != null) drawInkTransformed(ink.filter { it.id in pickSet }, mtx, PageLayout.ORIGIN_X, oy, ::inkPath)
                    drawLiveInk(liveInk, PageLayout.ORIGIN_X, oy, p.text)
                    drawInkSelection(pick, selLive, CoreSelectGeom, PageLayout.ORIGIN_X, oy, p.accent, p.bg)
                },
            header = {
                Column {
                    PageHeader(
                        meta, sub, p, false, Modifier.width((visibleW - (PageLayout.ORIGIN_X + PageLayout.BOX_PAD_X).dp - 40.dp).coerceAtLeast(100.dp)),
                        firstBox = boxes.sortedWith(compareBy<com.notivelo.core.PageBox>({ it.y }, { it.x })).firstOrNull()?.id,
                    )
                    if (picker != null) {
                        Spacer(Modifier.height(28.dp))
                        picker()
                    }
                }
            },
            box = { b ->
                val live = editingId == b.id
                // The box's own place, not a drag preview (an edited picture box is drawn its inset up and left of it).
                val at = placedById[b.id] ?: b
                val hooks = if (live) BoxFrameHooks(
                    x = (at.x - PageLayout.ORIGIN_X).toDouble(), y = (at.y - oy).toDouble(), w = at.width.toDouble(), ruled = ruled,
                    onPreview = { drag = it },
                    onCommit = { d ->
                        drag = d
                        if (d.moved) actions.moveBox(d.id, d.x, d.y)
                        if (d.resized) actions.resizeBox(d.id, d.w)
                        if (!d.moved && !d.resized) drag = null
                    },
                ) else null
                // A tap well right of a picture in this box (ImageBeside.kt): a new box there, as a tap on empty canvas makes one,
                // its first line level with the picture's top. Arguments in px from the box's top-left.
                val makeBeside: (Float, Float) -> Unit = { tx, top ->
                    val (nx, ny) = ImageBeside.newBoxAt((b.x - PageLayout.ORIGIN_X).toDouble(), (b.y - oy).toDouble(), tx / density1, top / density1)
                    actions.createBox(nx, ny)
                }
                val beside = if (canTypeHere && !inkSettings.open) makeBeside else null
                // A picture dragged out of its box or a picture box dragged (PictureBoxUi.kt), from the box's own place.
                val picture = if (canTypeHere && !inkSettings.open) PictureHooks(
                    x = (at.x - PageLayout.ORIGIN_X).toDouble(), y = (at.y - oy).toDouble(), w = at.width.toDouble(), ruled = ruled,
                    onPreview = { drag = it },
                    onCommit = { d ->
                        drag = d
                        actions.moveBox(d.id, d.x, d.y)
                    },
                ) else null
                BoxView(b.id, byId[b.id], env, Modifier.width(b.width.dp + if (live) BoxGeom.FRAME_END.dp else 0.dp), hooks, beside, picture)
            },
        )
        // The page outline (3+ headings; hidden at 700 wide or less, as the web's container rule).
        if (visibleW > 700.dp) {
            val headings = remember(laidOut, byId) { PageOutline.items(laidOut, byId) }
            OutlineRail(headings, laidOut, scroll, env, Modifier.align(Alignment.TopEnd))
        }
        val canvasMenu = selection?.menu as? BoxMenu.OnCanvas
        if (selection != null && canvasMenu != null) {
            ContextPopup(canvasMenu.x, canvasMenu.y, { selection.closeMenu() }) { CanvasMenuCard(canvasMenu, selection, actions, p) }
        }
    }
}

/** The surface: header at the top, boxes at their places; sized past the boxes (240 right, 320 down). */
@Composable
private fun CanvasSurface(
    placed: List<PlacedBox>,
    squeezed: Set<String>,
    visibleW: Dp,
    visibleH: Dp,
    hasIcon: Boolean,
    editingId: String?,
    modifier: Modifier,
    header: @Composable () -> Unit,
    box: @Composable (PlacedBox) -> Unit,
) {
    Layout(
        content = {
            Box { header() }
            for (b in placed) Box { box(b) }
        },
        modifier = modifier,
    ) { measurables, constraints ->
        val headerX = (PageLayout.ORIGIN_X + PageLayout.BOX_PAD_X).dp.roundToPx()
        val top = 32.dp.roundToPx()
        val header = measurables[0].measure(Constraints(maxWidth = (visibleW.roundToPx() - headerX).coerceAtLeast(0), maxHeight = Constraints.Infinity))
        val frameEnd = BoxGeom.FRAME_END.dp.roundToPx()
        val frameTop = BoxGeom.FRAME_TOP.dp.roundToPx()
        val items = placed.mapIndexed { i, b ->
            val w = b.width.dp.roundToPx() + if (b.id == editingId) frameEnd else 0
            b to measurables[i + 1].measure(Constraints(minWidth = w, maxWidth = w, maxHeight = Constraints.Infinity))
        }.let { measured ->
            // A squeezed wide box (narrow window) re-wraps taller: the boxes under it are drawn below it (view only).
            if (squeezed.isEmpty()) measured else {
                val heights = measured.associate { (b, pl) -> b.id to (pl.height - if (b.id == editingId) frameTop else 0).toDp().value }
                val ys = PageLayout.pushDown(measured.map { it.first }, heights, squeezed)
                measured.mapIndexed { i, (_, pl) -> ys[i] to pl }
            }
        }
        val maxX = items.maxOfOrNull { (b, pl) -> b.x.dp.roundToPx() + pl.width } ?: 0
        val maxY = items.maxOfOrNull { (b, pl) -> b.y.dp.roundToPx() + pl.height - if (b.id == editingId) frameTop else 0 } ?: 0
        val oy = (PageLayout.ORIGIN_Y + PageLayout.iconShift(hasIcon, false)).dp.roundToPx()
        val width = maxOf(maxX + 240.dp.roundToPx(), visibleW.roundToPx())
        val height = maxOf(maxY + 320.dp.roundToPx(), oy + 320.dp.roundToPx(), visibleH.roundToPx())
        layout(width, height) {
            header.placeRelative(headerX, top)
            for ((b, pl) in items) pl.placeRelative(b.x.dp.roundToPx(), b.y.dp.roundToPx() - if (b.id == editingId) frameTop else 0)
        }
    }
}

/**
 * A box: its blocks as drawn text, or, once tapped (and the page is live), the text view over the box's editor session.
 * On the tablet canvas the box being edited also wears the web's frame ([frame] set): a drag bar on its top edge and a
 * width handle on its right edge.
 */
@Composable
private fun BoxView(
    boxId: String, content: BoxContent?, env: PageEnv, modifier: Modifier = Modifier, frame: BoxFrameHooks? = null,
    beside: ((Float, Float) -> Unit)? = null,
    picture: PictureHooks? = null,
) {
    val p = env.palette
    val nodes = content?.nodes.orEmpty()
    val ec = LocalEditContext.current
    val actions = LocalPageActions.current
    val editing = ec.editing?.takeIf { it.boxId == boxId }
    // Where the box is on screen, for a block dropped on it by the grip (edit/BlockDrag.kt).
    DisposableEffect(boxId) { onDispose { BlockDrag.boxes.remove(boxId) } }
    val placed = modifier.onGloballyPositioned { c ->
        val at = c.positionInWindow()
        BlockDrag.boxes[boxId] = Rect(at, Size(c.size.width.toFloat(), c.size.height.toFloat()))
    }
    if (editing != null) {
        val pictureEdit = PictureEdit(boxId, boxId in ec.pictures, picture)
        CompositionLocalProvider(LocalPictureEdit provides pictureEdit) {
            if (frame == null) BoxEditor(editing, env, ec, placed)
            else CompositionLocalProvider(LocalBesideImage provides beside) { FramedEditor(editing, env, ec, frame, placed) }
        }
        return
    }
    if (boxId in ec.pictures) {
        // A picture box: just its picture (PictureBoxUi.kt).
        PictureBoxView(boxId, nodes, env, placed, picture)
        return
    }
    val sel = LocalBoxSelection.current
    val selNow by rememberUpdatedState(sel)
    val editingNow by rememberUpdatedState(ec.editing)
    val envNow by rememberUpdatedState(env)
    val besideNow by rememberUpdatedState(beside)
    // The box's drawn pictures, for a tap beside one (ImageBeside.kt).
    val pictures = remember(boxId) { PictureSpots() }
    pictures.top = nodes
    val tap = Modifier.pointerInput(boxId) {
        // The task line the press started on (TaskModelUi.kt): a long-press there starts the note's selection of task lines, and
        // while lines are picked a tap on one picks or unpicks it.
        var line: String? = null
        detectTapGestures(
            // Not on a task line: a title press noted earlier (Blocks.kt TaskLine, TitlePress) is stale.
            onPress = { line = TaskLinePress.take(); if (line == null) com.notivelo.app.edit.TitlePress.clear() },
            onLongPress = { o ->
                val s = selNow
                val page = envNow.pageId
                val l = line
                if (l != null && page != null) {
                    if (editingNow != null) actions.stopEditing()
                    if (l !in envNow.picked) actions.taskModel.pick(l, page)
                } else if (s != null && BoxSelection.selectable(boxId)) {
                    if (editingNow != null) actions.stopEditing()
                    s.longPressBox(boxId, o.x.toInt(), o.y.toInt())
                }
            },
        ) { o ->
            val l = line
            val page = envNow.pageId
            if (l != null && page != null && envNow.selecting && TaskLinePress.shift) {
                // Shift+click in select mode: the range from the last pick, in the page's drawn order
                val ids = envNow.tasks.values.filter { it.pageId == page && !it.locked }.map { it.id }
                actions.taskModel.pickRange(TaskLinePress.order(ids), l, page)
            } else if (l != null && page != null && (envNow.picked.isNotEmpty() || envNow.selecting)) actions.taskModel.pick(l, page)
            else if (selNow?.tapBox(boxId) != true) {
                // Well right of a top-level picture (tablet canvas): a new box there, not this box edited (ImageBeside.kt).
                val make = besideNow
                val top = if (make != null && l == null && !envNow.selecting) pictures.besideAt(o.x, o.y, ImageBeside.GAP * density) else null
                if (make != null && top != null) make(o.x, top) else actions.startEditing(boxId, o.x, o.y)
            }
        }
    }
    val selected = sel?.isSelected(boxId) == true
    // Links in the drawn text (NoteLinks.kt): where the box is, and the link menu a long-press on a link opens.
    val links = remember(boxId) { NoteLinkHost(boxId) }
    val canType = LocalCanType.current
    Box(placed) {
        Column(
            Modifier
                .fillMaxWidth()
                .testTag("box-$boxId")
                .onGloballyPositioned { links.coords = it }
                .onGloballyPositioned { pictures.coords = it }
                .then(if (selected) Modifier.border(2.dp, p.accent, RoundedCornerShape(6.dp)) else Modifier)
                .then(tap)
                .padding(horizontal = PageLayout.BOX_PAD_X.dp, vertical = PageLayout.BOX_PAD_Y.dp),
        ) {
            if (isBlank(nodes)) {
                if (canType) WText("Type '/' for commands…", env.body, p.textPlaceholder, lineHeight = 1.7f)
                else Spacer(Modifier.height((env.body * 1.7f).dp))
            } else {
                CompositionLocalProvider(LocalFindBox provides boxId, LocalNoteLinkHost provides links, LocalPictureSpots provides pictures) { BlockList(nodes, env) }
            }
        }
        val m = sel?.menu
        if (sel != null && m is BoxMenu.OnBox && m.boxId == boxId) {
            ContextPopup(m.x, m.y, { sel.closeMenu() }) { BoxMenuCard(sel, actions, p, env.phone) }
        }
        val lm = links.menu
        if (lm != null) {
            ContextPopup(lm.x.toInt(), lm.y.toInt(), { links.menu = null }) {
                LinkMenuCard(links, lm, p, editable = canType && env.pageId != null && !env.selecting)
            }
        }
    }
}

/**
 * The selected box (`.canvas-box:focus-within` with its `.canvas-box-move` and `.canvas-box-width`): a 1 dp strong border on
 * the page colour, a bar over the top edge (12 dp shown, 28 to grab) that moves it, a pill on the right edge (28 x 80 to grab)
 * that sets its width. The frame's room above and to the right is part of this composable, so the box does not shift.
 */
@Composable
private fun FramedEditor(editing: EditingBox, env: PageEnv, ec: EditContext, frame: BoxFrameHooks, modifier: Modifier) {
    val p = env.palette
    val shape = RoundedCornerShape(6.dp)
    val density = LocalDensity.current.density
    val hooks by rememberUpdatedState(frame)
    val id = editing.boxId
    Box(modifier) {
        Box(Modifier.padding(top = BoxGeom.FRAME_TOP.dp, end = BoxGeom.FRAME_END.dp).fillMaxWidth().background(p.bg, shape).border(1.dp, p.borderStrong, shape)) {
            BoxEditor(editing, env, ec, Modifier.fillMaxWidth())
        }
        Box(
            Modifier.align(Alignment.TopStart).padding(end = BoxGeom.FRAME_END.dp).fillMaxWidth().height(28.dp).pointerInput(id) {
                var start: BoxFrameHooks? = null
                var total = Offset.Zero
                var last: BoxDrag? = null
                detectDragGestures(
                    onDragStart = { start = hooks; total = Offset.Zero; last = null },
                    onDrag = { change, amount ->
                        change.consume()
                        total += amount
                        val st = start
                        if (st != null) {
                            val (nx, ny) = BoxGeom.moved(st.x, st.y, (total.x / density).toDouble(), (total.y / density).toDouble(), st.ruled)
                            val d = BoxDrag(id, nx, ny, st.w, moved = true)
                            last = d
                            st.onPreview(d)
                        }
                    },
                    onDragEnd = {
                        val st = start
                        val d = last
                        if (st != null && d != null && (d.x != st.x || d.y != st.y)) st.onCommit(d) else st?.onPreview(null)
                    },
                    onDragCancel = { start?.onPreview(null) },
                )
            },
        ) {
            Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(12.dp).background(p.bgPressed, RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp)))
        }
        Box(
            Modifier.align(Alignment.CenterEnd).offset(y = (BoxGeom.FRAME_TOP / 2).dp).width(28.dp).height(80.dp).pointerInput(id) {
                var start: BoxFrameHooks? = null
                var total = 0f
                var last: BoxDrag? = null
                detectDragGestures(
                    onDragStart = { start = hooks; total = 0f; last = null },
                    onDrag = { change, amount ->
                        change.consume()
                        total += amount.x
                        val st = start
                        if (st != null) {
                            val d = BoxDrag(id, st.x, st.y, BoxGeom.resized(st.w, (total / density).toDouble()), resized = true)
                            last = d
                            st.onPreview(d)
                        }
                    },
                    onDragEnd = {
                        val st = start
                        val d = last
                        if (st != null && d != null && d.w != st.w) st.onCommit(d) else st?.onPreview(null)
                    },
                    onDragCancel = { start?.onPreview(null) },
                )
            },
        ) {
            Box(Modifier.align(Alignment.Center).size(width = 3.dp, height = 24.dp).background(p.borderStrong, RoundedCornerShape(2.dp)))
        }
    }
}

/** Whether this person can type on the open page (false: a viewer, a View only notebook, a page in the Trash). */
internal val LocalCanType = compositionLocalOf { true }

/** A lone empty paragraph: the one box that shows the placeholder unfocused. */
internal fun isBlank(nodes: List<ContentNode>): Boolean =
    nodes.size == 1 && nodes[0].kind == NodeKind.Paragraph && nodes[0].children.isEmpty()

private fun DrawScope.drawRules(rules: String, originY: Float, color: Color) {
    if (rules != "lines" && rules != "grid") return
    val step = 28.dp.toPx()
    val top = (originY + 7f).dp.toPx()
    var y = top + step - 1.dp.toPx()
    while (y < size.height) {
        drawRect(color, Offset(0f, y), androidx.compose.ui.geometry.Size(size.width, 1.dp.toPx()))
        y += step
    }
    if (rules == "grid") {
        var x = 0f
        while (x < size.width) {
            drawRect(color, Offset(x, top), androidx.compose.ui.geometry.Size(1.dp.toPx(), size.height - top))
            x += step
        }
    }
}

private fun inkPath(ops: FloatArray): Path {
    val path = Path()
    path.fillType = PathFillType.NonZero
    var i = 0
    while (i < ops.size) {
        when (ops[i].toInt()) {
            0 -> { path.moveTo(ops[i + 1], ops[i + 2]); i += 3 }
            1 -> { path.lineTo(ops[i + 1], ops[i + 2]); i += 3 }
            2 -> { path.addOval(Rect(Offset(ops[i + 1], ops[i + 2]), ops[i + 3])); i += 4 }
            3 -> { path.close(); i += 1 }
            else -> i = ops.size
        }
    }
    return path
}

/** Strokes in page points from the surface's origin: highlighters go under the boxes, pens over (core `inkStrokes` + `inkOutline`). */
private fun DrawScope.drawInk(shapes: List<InkShape>, originX: Float, originY: Float, hide: Set<String> = emptySet()) {
    if (shapes.isEmpty()) return
    val d = density
    val ox = originX.dp.toPx()
    val oy = originY.dp.toPx()
    withTransform({
        translate(ox, oy)
        scale(d, d, Offset.Zero)
    }) {
        for (s in shapes) if (s.id !in hide) drawPath(inkPath(s.ops), Color(s.argb))
    }
}

// Phone canvas ---------------------------------------------------------------------------------------------------------

@Composable
private fun PhoneCanvas(
    meta: PageMeta, sub: String, boxes: List<com.notivelo.core.PageBox>, content: List<BoxContent>,
    ink: List<InkShape>, rules: String, env: PageEnv, scrollPx: Int, editingId: String?, live: Boolean, inkSettings: InkSettings, rev: Int,
    picker: (@Composable () -> Unit)?,
) {
    val p = env.palette
    val liveInk = remember { InkLive() }
    val pick = LocalInkPick.current
    val selLive = remember { InkSelectLive() }
    val pickSet = remember(pick) { pick.ids.toSet() }
    LaunchedEffect(rev) { liveInk.clear(); selLive.clear() }
    val stacked = remember(boxes, content, editingId) { PageLayout.stack(boxes, content, editingId) }
    val byId = remember(content) { content.associateBy { it.boxId ?: "default" } }
    val hasIcon = !meta.icon.isNullOrEmpty()
    val shift = PageLayout.iconShift(hasIcon, true)
    val scroll = rememberScrollState(scrollPx)
    val boxTops = remember { mutableMapOf<String, Int>() }
    var viewportPx by remember { mutableStateOf(0) }
    FollowScroll(scroll, viewportPx) { id -> boxTops[id] }
    val pens = ink.filter { !it.highlighter }
    val glows = ink.filter { it.highlighter }
    val originY = PageLayout.PHONE_ORIGIN_Y + shift
    val ruleColor = PagePalettes.rule(p)
    val actions = LocalPageActions.current
    Column(
        Modifier
            .fillMaxSize()
            .onSizeChanged { viewportPx = it.height }
            .testTag("page-scroll")
            .verticalScroll(scroll)
            .pointerInput(Unit) { detectTapGestures { actions.stopEditing() } }
            .inkInput(inkSettings, liveInk, 0f, originY, actions::addInkStroke, actions::eraseInk)
            .inkSelectInput(inkSettings, pick, selLive, CoreSelectGeom, 0f, originY, actions::inkLasso, actions::inkTap) { m -> actions.inkApply(InkOp.Transform(m)) }
            .drawBehind { drawRules(rules, originY, ruleColor) }
            .drawWithContent {
                val mtx = selLive.matrix
                val hide = if (mtx != null) pickSet else emptySet()
                drawInk(glows, 0f, originY, hide)
                drawContent()
                drawInk(pens, 0f, originY, hide)
                if (mtx != null) drawInkTransformed(ink.filter { it.id in pickSet }, mtx, 0f, originY, ::inkPath)
                drawLiveInk(liveInk, 0f, originY, p.text)
                drawInkSelection(pick, selLive, CoreSelectGeom, 0f, originY, p.accent, p.bg)
            },
    ) {
        Spacer(Modifier.height(12.dp))
        PageHeader(meta, sub, p, true, Modifier.padding(horizontal = 20.dp), firstBox = stacked.firstOrNull()?.id)
        Spacer(Modifier.height((22f + 6f - PageLayout.BOX_PAD_Y + PageLayout.phoneTopGap(stacked.size)).dp))
        for (b in stacked) {
            BoxView(b.id, byId[b.id], env, Modifier.onGloballyPositioned { boxTops[b.id] = it.positionInParent().y.roundToInt() }.padding(horizontal = 9.dp).fillMaxWidth())
            Spacer(Modifier.height(3.5.dp))
            Box(Modifier.padding(horizontal = 20.dp).fillMaxWidth().height(1.dp).background(p.border))
            Spacer(Modifier.height(5.dp))
        }
        if (picker != null) Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) { picker() }
        // The web's stacked layout has no free placement: a box is added under the others.
        if (live) {
            Row(
                Modifier.padding(horizontal = 12.dp, vertical = 4.dp).tappable { val (bx, by) = BoxGeom.below(boxes); actions.createBox(bx, by) }.padding(horizontal = 8.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                LIcon(Ic.plus, 15.dp, p.textMuted)
                WText("Add a text box", 14f, p.textMuted, lineHeight = 1.4f)
            }
        }
        Spacer(Modifier.height(96.dp))
    }
}
