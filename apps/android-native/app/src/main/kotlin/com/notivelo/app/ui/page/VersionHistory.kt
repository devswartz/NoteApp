package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.notivelo.app.R
import com.notivelo.app.ui.pages.canEditPage
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.notivelo.app.data.Backend
import com.notivelo.app.data.PageHandle
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.tappable
import com.notivelo.core.BoxContent
import com.notivelo.core.PageVersion
import com.notivelo.core.WorkspaceMember
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What a version history call does (AppViewModel runs it off the main thread). */
sealed interface VersionOp {
    data class Load(val pageId: String) : VersionOp
    data class Preview(val pageId: String, val versionId: String) : VersionOp
    data class Restore(val versionId: String) : VersionOp
}

/**
 * Version history (the web's `VersionHistory.tsx`): the page's saved versions, a read-only preview of one (its boxes in reading
 * order), and Restore (the core saves the current state as "before restore" first, so a restore can be undone by restoring
 * that one). Compose state; the calls go through [ShellActions.versions].
 */
object PageVersions {
    var openFor by mutableStateOf<String?>(null)
        private set
    var list by mutableStateOf<List<PageVersion>?>(null)
        private set
    var selected by mutableStateOf<String?>(null)
        private set
    var preview by mutableStateOf<List<BoxContent>?>(null)
        private set
    var busy by mutableStateOf(false)
        private set

    /** Phones: the preview is on screen (else the list). */
    var phonePreview by mutableStateOf(false)

    fun open(pageId: String, actions: ShellActions) {
        openFor = pageId
        list = null
        selected = null
        preview = null
        busy = false
        phonePreview = false
        actions.versions(VersionOp.Load(pageId))
    }

    fun close() {
        openFor = null
        list = null
        selected = null
        preview = null
        busy = false
    }

    fun select(id: String, actions: ShellActions) {
        val page = openFor ?: return
        if (selected == id) return
        selected = id
        preview = null
        actions.versions(VersionOp.Preview(page, id))
    }

    /** The calls (blocking). Restore needs the open page's handle. */
    fun run(backend: Backend, handle: PageHandle?, op: VersionOp): Any = when (op) {
        is VersionOp.Load -> backend.pageVersions(op.pageId)
        is VersionOp.Preview -> backend.pageVersionContent(op.pageId, op.versionId)
        is VersionOp.Restore -> (handle ?: throw com.notivelo.app.data.BackendError.Other("The page is not open.")).restoreVersion(op.versionId)
    }

    /** An answer, on the main thread: the list (the newest selected, as the web), a preview, or a finished restore. */
    fun apply(op: VersionOp, result: Any?, actions: ShellActions) {
        when (op) {
            is VersionOp.Load -> {
                if (op.pageId != openFor) return
                @Suppress("UNCHECKED_CAST")
                val l = (result as? List<PageVersion>).orEmpty()
                list = l
                l.firstOrNull()?.let { select(it.id, actions) }
            }
            is VersionOp.Preview -> if (op.versionId == selected) {
                @Suppress("UNCHECKED_CAST")
                preview = (result as? List<BoxContent>).orEmpty()
            }
            is VersionOp.Restore -> close()
        }
    }

    fun failed(op: VersionOp) {
        when (op) {
            is VersionOp.Load -> if (op.pageId == openFor) list = emptyList()
            is VersionOp.Preview -> if (op.versionId == selected) preview = emptyList()
            is VersionOp.Restore -> busy = false
        }
    }

    fun startRestore(actions: ShellActions) {
        val id = selected ?: return
        if (busy) return
        busy = true
        actions.versions(VersionOp.Restore(id))
    }

    /** "Tue 1 Dec, 14:05" (the web's `toLocaleString` with weekday, day, month, hour, minute). */
    fun when_(iso: String, zone: ZoneId): String = try {
        DateTimeFormatter.ofPattern("EEE d MMM, HH:mm", Locale.getDefault()).format(Instant.parse(iso).atZone(zone))
    } catch (e: Exception) {
        iso
    }

    /** The list row's second line: "Sam · 5m ago · before restore". */
    fun meta(v: PageVersion, members: List<WorkspaceMember>, ago: String): String {
        val who = members.firstOrNull { it.id == v.authorId }?.name ?: "Unknown"
        val reason = when (v.reason) {
            "restore" -> " · before restore"
            "manual" -> " · saved"
            else -> ""
        }
        return "$who · $ago$reason"
    }

    /** The boxes the preview shows: ones with something in them. */
    fun shown(content: List<BoxContent>): List<BoxContent> = content.filter { it.nodes.isNotEmpty() }

    internal fun resetForTests() = close()
}

/** The dialog (tablets: 1040 x 720 at most, list beside the preview; phones: full screen, list then preview). */
@Composable
fun VersionHistoryDialog(env: PageEnv, members: List<WorkspaceMember>, canRestore: Boolean, p: Palette, actions: ShellActions) {
    if (PageVersions.openFor == null) return
    Dialog(onDismissRequest = { PageVersions.close() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            val phone = env.phone
            val w = if (phone) maxWidth else minOf(1040.dp, maxWidth - 32.dp)
            val h = if (phone) maxHeight else minOf(720.dp, maxHeight * 0.8f)
            val shape = RoundedCornerShape(if (phone) 0.dp else 12.dp)
            Box(Modifier.width(w).height(h).background(p.bg, shape).border(if (phone) 0.dp else 1.dp, p.border, shape).testTag("version-history")) {
                if (phone) {
                    if (!PageVersions.phonePreview || PageVersions.selected == null) {
                        VersionList(members, p, actions, true, Modifier.fillMaxSize())
                    } else {
                        Column(Modifier.fillMaxSize()) { VersionPreview(env, canRestore, p, actions, true) }
                    }
                } else {
                    Row(Modifier.fillMaxSize()) {
                        VersionList(members, p, actions, false, Modifier.width(260.dp).fillMaxHeight())
                        Column(Modifier.weight(1f).fillMaxHeight()) { VersionPreview(env, canRestore, p, actions, false) }
                    }
                }
            }
        }
    }
}

@Composable
private fun VersionList(members: List<WorkspaceMember>, p: Palette, actions: ShellActions, phone: Boolean, modifier: Modifier) {
    val now = LocalNow.current
    val zone = ZoneId.systemDefault()
    Column(
        modifier.background(p.bgSubtle).drawBehind {
            if (!phone) drawLine(p.border, Offset(size.width - 0.5.dp.toPx(), 0f), Offset(size.width - 0.5.dp.toPx(), size.height), strokeWidth = 1.dp.toPx())
        }.verticalScroll(rememberScrollState()).padding(8.dp),
    ) {
        Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, top = 8.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            LIcon(Ic.rotateCcw, 16.dp, p.text)
            WText("Version history", 14f, p.text, Modifier.weight(1f), weight = 600)
            Box(Modifier.size(28.dp).tappable { PageVersions.close() }.testTag("version-close"), contentAlignment = Alignment.Center) { LIcon(Ic.x, 16.dp, p.text2) }
        }
        val list = PageVersions.list
        when {
            list == null -> WText("Loading…", 12.5f, p.textMuted, Modifier.padding(8.dp))
            list.isEmpty() -> WText(
                "No earlier versions yet. Snapshots are taken every few minutes while a page is being edited.",
                12.5f, p.textMuted, Modifier.padding(8.dp), lineHeight = 1.5f, maxLines = 4,
            )
            else -> for (v in list) {
                val on = v.id == PageVersions.selected
                Column(
                    Modifier.fillMaxWidth().background(if (on && !phone) p.accentSoft else Color.Transparent, RoundedCornerShape(7.dp))
                        .tappable {
                            PageVersions.select(v.id, actions)
                            if (phone) PageVersions.phonePreview = true
                        }.padding(horizontal = 10.dp, vertical = 7.dp).testTag("version-${v.id}"),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    WText(PageVersions.when_(v.at, zone), 14f, p.text, weight = 500)
                    WText(PageVersions.meta(v, members, relativeTime(v.at, now)), 12.5f, p.textMuted)
                }
            }
        }
    }
}

@Composable
private fun VersionPreview(env: PageEnv, canRestore: Boolean, p: Palette, actions: ShellActions, phone: Boolean) {
    val v = PageVersions.list?.firstOrNull { it.id == PageVersions.selected }
    val content = PageVersions.preview
    Row(
        Modifier.fillMaxWidth().hairline(p.border).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (phone) {
            Box(Modifier.size(28.dp).tappable { PageVersions.phonePreview = false }.testTag("version-back"), contentAlignment = Alignment.Center) { LIcon(Ic.chevronLeft, 18.dp, p.text2) }
        }
        WText(
            if (v != null && content != null) "${v.title.ifEmpty { "Untitled" }} · ${PageVersions.when_(v.at, ZoneId.systemDefault())}" else "Loading…",
            12.5f, p.textMuted, Modifier.weight(1f),
        )
        if (canRestore) {
            val ok = content != null && !PageVersions.busy
            Row(
                Modifier.height(28.dp).alpha(if (ok) 1f else 0.5f).background(p.accentSolid, RoundedCornerShape(8.dp))
                    .then(if (ok) Modifier.tappable { PageVersions.startRestore(actions) } else Modifier)
                    .padding(horizontal = 10.dp).testTag("version-restore"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                LIcon(Ic.rotateCcw, 14.dp, Color.White)
                WText(if (phone) "Restore" else "Restore this version", 13f, Color.White, weight = 500, lineHeight = 1f)
            }
        }
    }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 16.dp)) {
        if (content != null) {
            val boxes = PageVersions.shown(content)
            if (boxes.isEmpty()) WText("This version is empty.", 14f, p.textMuted)
            boxes.forEachIndexed { i, b ->
                Column(
                    Modifier.fillMaxWidth().then(
                        if (i > 0) Modifier.padding(top = 12.dp).hairline(p.border, top = true).padding(top = 12.dp) else Modifier,
                    ),
                ) { BlockList(b.nodes, env) }
            }
        }
    }
}

/**
 * The page bar's "Page options" (MoreHorizontal 18 in 32x32), in the web's order (PageView.tsx `PageMenuItems`, Apple's
 * `pageOptions`): Share… | Lock page (or Lock now and Remove lock… on a locked page), Duplicate, Save as template…, Version
 * history | Export as Markdown, Export as PDF…, Print, Print page colour (kept on this device), Import Markdown…, Import PDF…,
 * Find in page | Move to…, Copy to… | Delete page. Phones put the note's Task menu first ([tasksFor]).
 */
@Composable
fun PageOptionsButton(pageId: String, enabled: Boolean, p: Palette, actions: ShellActions, state: com.notivelo.app.data.AppState, tasksFor: com.notivelo.app.data.AppState? = null) {
    var open by androidx.compose.runtime.remember { mutableStateOf(false) }
    Box {
        Box(
            Modifier.size(32.dp).then(if (enabled) Modifier.tappable { open = !open } else Modifier).testTag("page-options"),
            contentAlignment = Alignment.Center,
        ) { LIcon(Ic.ellipsis, 18.dp, p.text2) }
        if (open) {
            val dy = with(androidx.compose.ui.platform.LocalDensity.current) { 36.dp.roundToPx() }
            androidx.compose.ui.window.Popup(
                alignment = Alignment.TopEnd,
                offset = androidx.compose.ui.unit.IntOffset(0, dy),
                onDismissRequest = { open = false },
                properties = androidx.compose.ui.window.PopupProperties(focusable = true),
            ) {
                val shape = RoundedCornerShape(10.dp)
                // As tall as its items (Mac audit 90), scrolling only past 560.
                Column(
                    Modifier.width(if (tasksFor != null) 288.dp else 260.dp).heightIn(max = 560.dp).background(p.bgElevated, shape).border(1.dp, p.border, shape)
                        .verticalScroll(androidx.compose.foundation.rememberScrollState()).padding(6.dp),
                ) {
                    // Phones: the note's Task menu comes first, under "Tasks" (docs/design/notes-task-dropdown.md; no shortcut hints).
                    if (tasksFor != null) {
                        TaskMenuSection(tasksFor, actions, pageId) { open = false }
                        OptionSeparator(p)
                    }
                    PageOptionItems(pageId, p, actions, state) { open = false }
                }
            }
        }
    }
}

/** The page menu's rows ([close] shuts the menu first). */
@Composable
private fun PageOptionItems(pageId: String, p: Palette, actions: ShellActions, state: com.notivelo.app.data.AppState, close: () -> Unit) {
    val pages = actions.pages
    val tree = state.tree
    val meta = tree?.pages?.firstOrNull { it.id == pageId }
    val section = tree?.sections?.firstOrNull { it.id == meta?.sectionId }
    val notebook = tree?.notebooks?.firstOrNull { it.id == section?.notebookId }
    val locked = meta?.locked == true
    // Editors may change the page; managing it (Duplicate, Move, Delete...) is the tree's edit right here (as the sidebar's menu).
    val canEdit = state.canEditPage(pageId)
    val canManage = canEdit
    val pageKind = com.notivelo.app.ui.pages.NodeKind.Page
    fun go(f: () -> Unit) { close(); f() }
    OptionRow(Ic.userPlus, "Share…", "page-option-share", p) { go { pages.open(com.notivelo.app.ui.pages.TreeDialog.Share(pageId)) } }
    OptionSeparator(p)
    if (locked) {
        OptionRow(Ic.lock, stringResource(R.string.pageMenu_lockNow), "page-option-lock-now", p) { go { actions.account.lockNotesNow() } }
        OptionRow(Ic.lock, stringResource(R.string.pageMenu_removeLock), "page-option-remove-lock", p) { go { pages.open(com.notivelo.app.ui.pages.TreeDialog.Lock(pageId, true)) } }
    } else if (canEdit) {
        if (!state.preview && meta != null && notebook?.visibility == "private") {
            OptionRow(Ic.lock, "Lock page", "page-option-lock", p) { go { pages.open(com.notivelo.app.ui.pages.TreeDialog.Lock(pageId, false)) } }
        } else {
            OptionRow(Ic.lock, "Lock page", "page-option-lock", p, enabled = false, note = "Only pages only you can see can be locked. Move it to a private notebook first.") {}
        }
    }
    if (canManage && !locked) {
        OptionRow(Ic.copy, "Duplicate", "page-option-duplicate", p) { go { pages.duplicate(pageKind, pageId) } }
        OptionRow(Ic.layoutTemplate, "Save as template…", "page-option-save-template", p) { go { pages.open(com.notivelo.app.ui.pages.TreeDialog.SaveTemplate(pageId)) } }
    }
    OptionRow(Ic.rotateCcw, "Version history", "page-option-history", p) { go { PageVersions.open(pageId, actions) } }
    OptionSeparator(p)
    OptionRow(Ic.download, "Export as Markdown", "page-option-markdown", p) { go { actions.exportMarkdown() } }
    OptionRow(Ic.download, "Export as PDF…", "page-option-pdf", p) { go { actions.exportPdf() } }
    OptionRow(Ic.printer, "Print", "page-option-print", p) { go { pages.printNode(pageKind, pageId, true) } }
    // A kept on/off choice (web `printPageColour`): Print follows it; the menu stays open to show the tick.
    OptionRow(null, stringResource(R.string.pageMenu_printPageColour), "page-option-print-colour", p, checked = com.notivelo.app.ui.pages.PrintPrefs.colour) {
        pages.setPrintColour(!com.notivelo.app.ui.pages.PrintPrefs.colour)
    }
    if (canEdit) {
        OptionRow(Ic.upload, "Import Markdown…", "page-option-import-md", p) { go { pages.requestImport(pageId, null) } }
        OptionRow(Ic.upload, stringResource(R.string.pageMenu_importPdf), "page-option-import-pdf", p) { go { pages.importPdf(meta?.sectionId) } }
    }
    // Android: find in this page's boxes (Ctrl+F with a keyboard).
    OptionRow(Ic.search, stringResource(R.string.menu_findInPage), "page-option-find", p) { go { PageFind.show() } }
    if (canManage) {
        OptionSeparator(p)
        OptionRow(Ic.folderInput, stringResource(R.string.pageMenu_moveTo), "page-option-move", p) { go { pages.open(com.notivelo.app.ui.pages.TreeDialog.Move(pageKind, pageId, false)) } }
        OptionRow(Ic.copy, stringResource(R.string.pageMenu_copyTo), "page-option-copy", p) { go { pages.open(com.notivelo.app.ui.pages.TreeDialog.Move(pageKind, pageId, true)) } }
        OptionSeparator(p)
        OptionRow(Ic.trash, "Delete page", "page-option-delete", p, danger = true) { go { pages.open(com.notivelo.app.ui.pages.TreeDialog.Delete(pageKind, pageId)) } }
    }
}

/** One row of the page menu: icon, label, an optional tick ([checked] non-null: a checked item), a note under a disabled one. */
@Composable
private fun OptionRow(
    icon: Int?, label: String, tag: String, p: Palette,
    enabled: Boolean = true, danger: Boolean = false, checked: Boolean? = null, note: String? = null, onClick: () -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.5f).then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = 10.dp).testTag(tag),
    ) {
        Row(
            Modifier.fillMaxWidth().height(32.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.width(15.dp), contentAlignment = Alignment.Center) {
                if (checked == true) LIcon(Ic.check, 15.dp, p.accent)
                else if (icon != null) LIcon(icon, 15.dp, if (danger) p.danger else p.textMuted)
            }
            WText(label, 14f, if (danger) p.danger else p.text)
        }
        if (note != null) WText(note, 12f, p.textMuted, Modifier.padding(start = 25.dp, bottom = 6.dp), lineHeight = 1.35f, maxLines = 3)
    }
}

@Composable
private fun OptionSeparator(p: Palette) {
    Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border))
}
