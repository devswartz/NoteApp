package com.notivelo.app.ui.pages

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.graphics.Color
import com.notivelo.app.look.parseHex
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.TABLET_MIN_WIDTH
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.SettingsField
import com.notivelo.app.ui.tappable

/** Shows the open tree menu or dialog ([PagesState.dialog]); hosted once by the root. */
@Composable
fun TreeHost(state: AppState, actions: ShellActions) {
    ExportHost(state, actions.pages)
    if (state.unified.share != null) com.notivelo.app.ui.share.NotebookShareDialog(state, actions)
    val dialog = state.pages.dialog
    // A notebook's menu reads the follow levels again (Follow shows only for one you share, with Catch up on).
    val notebookMenu = (dialog as? TreeDialog.Menu)?.takeIf { it.kind == NodeKind.Notebook }?.id
    val catchUpOn = com.notivelo.app.ui.notifications.CatchUpRules.tabShown(state.account.inbox.catchUp.count)
    androidx.compose.runtime.LaunchedEffect(notebookMenu, catchUpOn) {
        if (notebookMenu != null && catchUpOn && !state.preview) actions.account.loadFollowLevels()
    }
    if (dialog == null) return
    val tree = state.tree ?: return
    val index = remember(tree) { TreeIndex(tree) }
    val pages = actions.pages
    when (dialog) {
        is TreeDialog.Menu -> TreeMenu(
            dialog, index, pages, state.pageId, dialog.id in (state.workspaceId?.let { state.pages.favourites[it] }.orEmpty()),
            canManage = dialog.kind != NodeKind.Notebook || state.canManage(dialog.id),
            canEdit = when (dialog.kind) {
                NodeKind.Notebook -> state.canEditNotebook(dialog.id)
                NodeKind.Section -> state.canEditSection(dialog.id)
                NodeKind.Page -> state.canEditPage(dialog.id)
            },
            onShareNotebook = { id -> pages.close(); actions.unified.openShare(id) },
            followLevel = if (dialog.kind == NodeKind.Notebook) com.notivelo.app.ui.notifications.CatchUpRules.followLevel(state.account.inbox.catchUp.count, state.account.inbox.catchUp.follow, dialog.id) else null,
            onFollow = { id -> pages.close(); actions.account.openFollow(id) },
            canMoveWorkspace = dialog.kind == NodeKind.Notebook && !state.preview &&
                NotebookMoveRules.canMove(state.canManage(dialog.id), state.workspaceOfNotebook(dialog.id), state.workspaces),
        )
        is TreeDialog.Create -> NameDialog(
            title = when (dialog.kind) {
                NodeKind.Notebook -> "New notebook"
                NodeKind.Section -> if (dialog.parentId == null) "New section" else "New subsection"
                NodeKind.Page -> "New page"
            },
            label = if (dialog.kind == NodeKind.Page) "Title" else "Name",
            initial = "", confirm = "Create", kind = dialog.kind, state = state.pages, pages = pages,
        ) { pages.create(dialog.kind, dialog.notebookId, dialog.parentId, it) }
        is TreeDialog.Rename -> NameDialog(
            title = "Rename ${TreeRules.noun(dialog.kind)}",
            label = if (dialog.kind == NodeKind.Page) "Title" else "Name",
            initial = when (dialog.kind) {
                NodeKind.Page -> index.page(dialog.id)?.title.orEmpty()
                else -> TreeRules.nameOf(index, dialog.kind, dialog.id).orEmpty()
            },
            confirm = "Rename", kind = dialog.kind, state = state.pages, pages = pages, rename = true,
        ) { pages.rename(dialog.kind, dialog.id, it) }
        is TreeDialog.Delete -> DeleteDialog(dialog, index, state.pages, pages, state.tasks)
        is TreeDialog.Move -> MoveDialog(dialog, index, state.pages, pages)
        is TreeDialog.MoveNotebook -> MoveNotebookDialog(dialog, TreeRules.nameOf(index, NodeKind.Notebook, dialog.id) ?: return, state, pages)
        is TreeDialog.MovePages -> MovePagesDialog(dialog, index, state.pages, pages)
        is TreeDialog.SaveTemplate -> SaveTemplateDialog(dialog, TreeRules.nameOf(index, NodeKind.Page, dialog.pageId) ?: return, state.pages, pages)
        is TreeDialog.DefaultTemplate -> DefaultTemplateDialog(dialog, TreeRules.nameOf(index, NodeKind.Section, dialog.sectionId) ?: return, state.pages, pages)
        is TreeDialog.NewFromTemplate -> NewFromTemplateDialog(dialog, TreeRules.nameOf(index, NodeKind.Section, dialog.sectionId) ?: return, state.pages, pages)
        TreeDialog.ManageTemplates -> ManageTemplatesDialog(state.pages, pages)
        is TreeDialog.Import -> ImportMenu(dialog, state, pages)
        is TreeDialog.Print -> PrintMenu(dialog, TreeRules.nameOf(index, dialog.kind, dialog.id) ?: return, pages)
        is TreeDialog.Lock -> LockDialog(dialog, state.pages, pages)
        TreeDialog.Unlock -> PasswordDialog("Unlock locked pages", "Enter your locked-notes password. They lock again after 5 minutes without activity.", "Unlock", state.pages, pages) { pages.unlockNotes(it) }
        is TreeDialog.Share -> com.notivelo.app.ui.share.ShareDialog(dialog.pageId, TreeRules.nameOf(index, NodeKind.Page, dialog.pageId) ?: return, state, pages)
        is TreeDialog.History -> com.notivelo.app.ui.share.HistoryDialog(dialog.pageId, TreeRules.nameOf(index, NodeKind.Page, dialog.pageId) ?: return, state, pages)
    }
}

@Composable
private fun NameDialog(
    title: String,
    label: String,
    initial: String,
    confirm: String,
    kind: NodeKind,
    state: PagesState,
    pages: PagesActions,
    rename: Boolean = false,
    onConfirm: (String) -> Unit,
) {
    var name by rememberSaveable(title, initial) { mutableStateOf(initial) }
    val ok = (if (rename) TreeRules.renameOk(kind, name) else TreeRules.nameOk(kind, name)) && !state.busy
    SettingsDialog(
        title = title,
        description = null,
        onClose = { pages.close() },
        footer = {
            SettingsButton("Cancel", { pages.close() }, enabled = !state.busy)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton(confirm, { onConfirm(name) }, kind = ButtonKind.Primary, enabled = ok, modifier = Modifier.testTag("tree-confirm"))
        },
    ) {
        SettingsField(label, name, { name = it }, error = state.error, ime = ImeAction.Done, onDone = { if (ok) onConfirm(name) }, modifier = Modifier.testTag("tree-name"))
    }
}

@Composable
private fun DeleteDialog(d: TreeDialog.Delete, index: TreeIndex, state: PagesState, pages: PagesActions, tasks: List<com.notivelo.core.Task>) {
    val name = TreeRules.nameOf(index, d.kind, d.id) ?: return
    // A page with open tasks asks what happens to them (the web's moveToTrash): to the Trash with the page, or kept in the task list.
    val open = if (d.kind == NodeKind.Page) TreeRules.openTasksOnPage(tasks, d.id) else 0
    if (open > 0) {
        val words = DeletePageRules.Words(
            openTaskOne = stringResource(R.string.deletePage_openTaskOne), openTasks = stringResource(R.string.deletePage_openTasks),
            taskOne = stringResource(R.string.deletePage_taskOne), tasks = stringResource(R.string.deletePage_tasks),
            moved = stringResource(R.string.deletePage_moved), movedWith = stringResource(R.string.deletePage_movedWith),
            withTasks = stringResource(R.string.deletePage_withTasks), kept = stringResource(R.string.deletePage_kept),
        )
        val count = DeletePageRules.count(open, words.openTaskOne, words.openTasks)
        val title = index.page(d.id)?.title.orEmpty().ifEmpty { stringResource(R.string.deletePage_untitled) }
        val phone = LocalConfiguration.current.screenWidthDp < TABLET_MIN_WIDTH
        val buttons: @Composable () -> Unit = {
            SettingsButton("Cancel", { pages.close() }, enabled = !state.busy)
            Box(Modifier.padding(start = 8.dp, top = 8.dp))
            SettingsButton(
                stringResource(R.string.deletePage_keep, count), { pages.delete(d.kind, d.id, DeletePageRules.toast(0, open, words)) },
                enabled = !state.busy, modifier = Modifier.testTag("tree-delete-keep"),
            )
            Box(Modifier.padding(start = 8.dp, top = 8.dp))
            SettingsButton(stringResource(R.string.deletePage_moveAll), { pages.delete(d.kind, d.id) }, kind = ButtonKind.Danger, enabled = !state.busy, modifier = Modifier.testTag("tree-delete"))
        }
        SettingsDialog(
            title = stringResource(R.string.deletePage_title, title),
            description = stringResource(R.string.deletePage_message, count),
            onClose = { pages.close() },
            // Three buttons do not fit side by side on a phone: there they stack, in the web's order.
            footer = { if (phone) Column(horizontalAlignment = Alignment.End) { buttons() } else buttons() },
            onEnter = { if (!state.busy) pages.delete(d.kind, d.id) },
        ) {
            if (state.error != null) WText(state.error, 13f, pal().danger, lineHeight = 1.4f, maxLines = 3)
        }
        return
    }
    SettingsDialog(
        title = TreeRules.deleteTitle(d.kind, name),
        description = TreeRules.deleteBody(d.kind),
        onClose = { pages.close() },
        footer = {
            SettingsButton("Cancel", { pages.close() }, enabled = !state.busy)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton("Move to Trash", { pages.delete(d.kind, d.id) }, kind = ButtonKind.Danger, enabled = !state.busy, modifier = Modifier.testTag("tree-delete"))
        },
        onEnter = { if (!state.busy) pages.delete(d.kind, d.id) },
    ) {
        if (state.error != null) WText(state.error, 13f, pal().danger, lineHeight = 1.4f, maxLines = 3)
    }
}

/** A menu surface: a bottom sheet on a phone (LOOK.md 7: context menus as bottom sheets), a centred card on a tablet. */
@Composable
internal fun MenuSurface(title: String?, onClose: () -> Unit, content: @Composable () -> Unit) {
    val phone = LocalConfiguration.current.screenWidthDp < TABLET_MIN_WIDTH
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        BoxWithConstraints(Modifier.fillMaxSize().tappable(onClose), contentAlignment = if (phone) Alignment.BottomCenter else Alignment.Center) {
            // No taller than the room there is (a phone in landscape or split screen): past that the rows scroll.
            MenuCardBox(title, phone, MenuFit.maxHeight(maxHeight.value, phone).dp, content)
        }
    }
}

/** How tall a menu's card may be in the [room] its dialog has (dp): a strip of the scrim stays free to tap the menu shut. */
internal object MenuFit {
    const val PHONE_MARGIN = 24f
    const val TABLET_MARGIN = 16f

    fun maxHeight(room: Float, phone: Boolean): Float = (room - if (phone) PHONE_MARGIN else 2 * TABLET_MARGIN).coerceAtLeast(0f)
}

/**
 * The menu's card itself (the dialog's content; the look shots draw it on its own). As tall as its rows, up to [maxHeight]
 * (none by default): past that the rows scroll under the title, which stays.
 */
@Composable
internal fun MenuCardBox(title: String?, phone: Boolean, maxHeight: Dp = Dp.Unspecified, content: @Composable () -> Unit) {
    val p = pal()
    val shape = if (phone) RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp) else RoundedCornerShape(12.dp)
    Column(
        Modifier
            .then(if (phone) Modifier.fillMaxWidth() else Modifier.widthIn(max = 280.dp).fillMaxWidth(0.9f))
            .heightIn(max = maxHeight)
            .tappable { }
            .background(p.bgElevated, shape)
            .border(1.dp, p.border, shape)
            .padding(if (phone) 12.dp else 6.dp)
            .testTag("tree-menu"),
    ) {
        if (title != null) {
            WText(title, 12f, p.textMuted, Modifier.padding(horizontal = 10.dp, vertical = 6.dp), weight = 600)
        }
        Column(Modifier.verticalScroll(rememberScrollState())) { content() }
    }
}

@Composable
internal fun MenuItem(label: String, icon: Int, tag: String, danger: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    val p = pal()
    val phone = LocalConfiguration.current.screenWidthDp < TABLET_MIN_WIDTH
    Row(
        Modifier
            .fillMaxWidth()
            .height(if (phone) 44.dp else 32.dp)
            .then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = 10.dp)
            .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        LIcon(icon, 15.dp, if (danger) p.danger else p.textMuted)
        WText(label, if (phone) 15f else 14f, if (danger) p.danger else if (enabled) p.text else p.textMuted, weight = 400)
    }
}

/** The colour row of the notebook and section menus: eight swatches, the current one ticked. */
@Composable
internal fun ColorRow(value: String, onPick: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp).testTag("menu-colours"), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        for (c in TreeColors) {
            val on = c.equals(value, ignoreCase = true)
            Box(
                Modifier.size(22.dp).background(parseHex(c), CircleShape).tappable { onPick(c) }.testTag("colour-$c"),
                contentAlignment = Alignment.Center,
            ) {
                if (on) LIcon(Ic.check, 12.dp, Color.White)
            }
        }
    }
}

@Composable
internal fun MenuDivider() {
    Box(Modifier.padding(vertical = 6.dp).fillMaxWidth().height(1.dp).background(pal().border))
}

/** "Notebook options" / "Section options" / "Page options" (LOOK.md 4.9). */
@Composable
private fun TreeMenu(
    menu: TreeDialog.Menu,
    index: TreeIndex,
    pages: PagesActions,
    openPageId: String?,
    favourite: Boolean,
    canManage: Boolean,
    canEdit: Boolean,
    onShareNotebook: (String) -> Unit,
    followLevel: com.notivelo.core.FollowLevel?,
    onFollow: (String) -> Unit,
    canMoveWorkspace: Boolean,
) {
    val name = TreeRules.nameOf(index, menu.kind, menu.id) ?: return
    MenuSurface(name, onClose = { pages.close() }) { TreeMenuItems(menu, index, pages, openPageId, favourite, canManage, onShareNotebook, followLevel, onFollow, canEdit, canMoveWorkspace) }
}

/**
 * The rows of a tree row's options menu ([canManage]: you manage the notebook, so Rename, Share and Delete show; [onShareNotebook] opens
 * its Share dialog; [canEdit]: you may change the notebook, else only what a viewer can do shows, as notesRows.tsx).
 */
@Composable
internal fun TreeMenuItems(
    menu: TreeDialog.Menu,
    index: TreeIndex,
    pages: PagesActions,
    openPageId: String?,
    favourite: Boolean,
    canManage: Boolean = true,
    onShareNotebook: (String) -> Unit = {},
    followLevel: com.notivelo.core.FollowLevel? = null,
    onFollow: (String) -> Unit = {},
    canEdit: Boolean = true,
    /** You manage the notebook and have another workspace to move it to: "Move to workspace…" shows. */
    canMoveWorkspace: Boolean = false,
) {
    run {
        when (menu.kind) {
            NodeKind.Notebook -> {
                if (canEdit) MenuItem("New section", Ic.folderPlus, "menu-new-section") { pages.open(TreeDialog.Create(NodeKind.Section, menu.id, null)) }
                if (canManage) MenuItem("Rename", Ic.pen, "menu-rename") { pages.open(TreeDialog.Rename(NodeKind.Notebook, menu.id)) }
                if (canManage) MenuItem("Share…", Ic.userPlus, "menu-share-notebook") { onShareNotebook(menu.id) }
                if (canMoveWorkspace) MenuItem(NotebookMoveText.MENU, Ic.folderInput, "menu-move-workspace") { pages.open(TreeDialog.MoveNotebook(menu.id)) }
                // Catch up: only for a notebook you share, with Catch up on (no icons or dots in the tree).
                if (followLevel != null) MenuItem("Follow…", Ic.bell, "menu-follow") { onFollow(menu.id) }
                MenuItem("Print…", Ic.printer, "menu-print") { pages.open(TreeDialog.Print(NodeKind.Notebook, menu.id)) }
                if (canEdit) ColorRow(index.notebook(menu.id)?.color.orEmpty()) { pages.setColor(NodeKind.Notebook, menu.id, it) }
                if (canManage) {
                    MenuDivider()
                    MenuItem("Delete notebook", Ic.trash, "menu-delete", danger = true) { pages.open(TreeDialog.Delete(NodeKind.Notebook, menu.id)) }
                }
            }
            NodeKind.Section -> {
                val section = index.section(menu.id)
                if (!canEdit) {
                    // A viewer: only what reads (notesRows.tsx gives viewers no section menu; Print is kept here).
                    MenuItem("Print…", Ic.printer, "menu-print") { pages.open(TreeDialog.Print(NodeKind.Section, menu.id)) }
                } else {
                    MenuItem("New page", Ic.filePlus, "menu-new-page") { pages.newPage(menu.id) }
                    if (section != null && TreeRules.canAddSubsection(index, section)) {
                        MenuItem("New subsection", Ic.folderPlus, "menu-new-subsection") { pages.open(TreeDialog.Create(NodeKind.Section, section.notebookId, section.id)) }
                    }
                    MenuItem("Rename", Ic.pen, "menu-rename") { pages.open(TreeDialog.Rename(NodeKind.Section, menu.id)) }
                    MenuItem("Duplicate", Ic.copy, "menu-duplicate") { pages.duplicate(NodeKind.Section, menu.id) }
                    MenuItem("Print…", Ic.printer, "menu-print") { pages.open(TreeDialog.Print(NodeKind.Section, menu.id)) }
                    MenuItem("New page from template…", Ic.layoutTemplate, "menu-new-from-template") { pages.open(TreeDialog.NewFromTemplate(menu.id)) }
                    MenuItem(stringResource(R.string.pageMenu_importPdf), Ic.upload, "menu-import-pdf") { pages.importPdf(menu.id) }
                    MenuItem("Default template…", Ic.layoutTemplate, "menu-default-template") { pages.open(TreeDialog.DefaultTemplate(menu.id)) }
                    MenuItem("Manage templates…", Ic.layoutTemplate, "menu-manage-templates") { pages.open(TreeDialog.ManageTemplates) }
                    MenuItem("Move to…", Ic.fileSymlink, "menu-move") { pages.open(TreeDialog.Move(NodeKind.Section, menu.id, false)) }
                    ColorRow(section?.color.orEmpty()) { pages.setColor(NodeKind.Section, menu.id, it) }
                    MenuDivider()
                    MenuItem("Delete section", Ic.trash, "menu-delete", danger = true) { pages.open(TreeDialog.Delete(NodeKind.Section, menu.id)) }
                }
            }
            NodeKind.Page -> {
                val locked = index.page(menu.id)?.locked == true
                val fav = favourite
                MenuItem(if (fav) "Remove from favourites" else "Add to favourites", Ic.star, "menu-favourite") { pages.toggleFavourite(menu.id); pages.close() }
                val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
                MenuItem("Copy link", Ic.link2, "menu-copy-link") {
                    pages.pageLink(menu.id)?.let { clipboard.setText(androidx.compose.ui.text.AnnotatedString(it)); pages.linkCopied() }
                    pages.close()
                }
                if (!locked) MenuItem("Share…", Ic.userPlus, "menu-share") { pages.open(TreeDialog.Share(menu.id)) }
                if (canEdit) MenuItem("Rename", Ic.pen, "menu-rename") { pages.open(TreeDialog.Rename(NodeKind.Page, menu.id)) }
                if (locked) {
                    MenuItem("Unlock locked pages…", Ic.lock, "menu-unlock") { pages.open(TreeDialog.Unlock) }
                    if (canEdit) MenuItem("Remove lock…", Ic.lock, "menu-remove-lock") { pages.open(TreeDialog.Lock(menu.id, true)) }
                } else if (canEdit) {
                    MenuItem("Lock page", Ic.lock, "menu-lock") { pages.open(TreeDialog.Lock(menu.id, false)) }
                    MenuItem("Duplicate", Ic.copy, "menu-duplicate") { pages.duplicate(NodeKind.Page, menu.id) }
                }
                MenuItem("Version history", Ic.clock, "menu-history") { pages.open(TreeDialog.History(menu.id)) }
                if (canEdit && !locked && menu.id == openPageId) MenuItem("Save as template…", Ic.layoutTemplate, "menu-save-template") { pages.open(TreeDialog.SaveTemplate(menu.id)) }
                if (!locked) MenuItem("Export as Markdown", Ic.download, "menu-export-md") { pages.exportMarkdown(menu.id); pages.close() }
                if (!locked) MenuItem("Export as PDF", Ic.download, "menu-export-pdf") { pages.exportPdf(menu.id); pages.close() }
                if (!locked) MenuItem("Print…", Ic.printer, "menu-print") { pages.printNode(NodeKind.Page, menu.id, true); pages.close() }
                if (canEdit && !locked && menu.id == openPageId) MenuItem("Import Markdown…", Ic.upload, "menu-import-md") { pages.requestImport(menu.id, null) }
                if (canEdit) {
                    // Several pages at once: select mode, then the bar's "Move to…" (Apple's iPad menu).
                    val selecting = LocalPagePicks.current.selecting
                    MenuItem(if (selecting) PageSelectRules.MENU_STOP else PageSelectRules.MENU_START, Ic.listChecks, "menu-select-pages") { pages.togglePageSelect(menu.id) }
                    MenuItem("Move to…", Ic.fileSymlink, "menu-move") { pages.open(TreeDialog.Move(NodeKind.Page, menu.id, false)) }
                    MenuDivider()
                    MenuItem("Delete page", Ic.trash, "menu-delete", danger = true) { pages.open(TreeDialog.Delete(NodeKind.Page, menu.id)) }
                }
            }
        }
    }
}
