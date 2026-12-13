package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Due
import com.notivelo.app.data.QuickAddState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.data.person
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.Avatar
import com.notivelo.app.edit.LocalLookEdit
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.page.priorityColor
import com.notivelo.app.ui.tappable
import com.notivelo.core.Task
import com.notivelo.core.TaskChanges

/** What the quick-add chips set besides the typed line (the line's own @, #, + and p1 come first; chips add to them). */
@Immutable
data class QuickExtras(
    val description: String = "",
    /** 1 to 3; 4 is "no priority" (the line decides). */
    val priority: Int = 4,
    /** ME (the default), null (unassigned) or a member id. */
    val assignee: String? = ME,
    val teamId: String? = null,
    val tagIds: List<String> = emptyList(),
    /** The workspace a standalone task goes to (null: the single workspace chip, else the default workspace). */
    val workspaceId: String? = null,
    /** Who sees it (unified workspaces): creator + assignee by default, a Team ([teamId]) or everyone in the workspace. */
    val audience: com.notivelo.core.TaskAudience = com.notivelo.core.TaskAudience.PRIVATE,
) {
    /**
     * These chips in workspace [ws] (tasks across workspaces): a team or tags picked elsewhere become the ones of the same name there
     * (or none), and a person stays only when they are a member there.
     */
    fun inWorkspace(ws: String, state: com.notivelo.app.data.AppState): QuickExtras = copy(
        teamId = com.notivelo.app.data.TasksAcross.teamIn(teamId, state.teamsBy, ws),
        tagIds = com.notivelo.app.data.TasksAcross.tagsIn(tagIds, state.tagsBy, ws),
        assignee = if (assignee == null || assignee == ME || state.membersBy[ws] == null) assignee else com.notivelo.app.data.TasksAcross.assigneeIn(assignee, state.membersBy, ws),
    )

    /** The changes to make on the task [made] after it is created; none when the chips set nothing. */
    fun changesFor(made: Task): TaskChanges? {
        val tags = (made.tagIds + tagIds).distinct()
        val c = TaskChanges(
            description = description.trim().ifEmpty { null },
            priority = if (priority in 1..3) priority.toUByte() else null,
            assigneeId = assignee?.takeIf { it != ME },
            clearAssignee = assignee == null,
            teamId = teamId,
            tagIds = if (tagIds.isNotEmpty() && tags != made.tagIds) tags else null,
        )
        return if (c == TaskChanges()) null else c
    }

    /**
     * What goes in when the line is [text]: a task group's assignee ([groupAssignee]) and team ([groupTeam]) give way to the line's
     * own @person and +team (TaskRow.tsx `InlineAdd`: `assignee ?? group.assigneeId`); chips picked by hand always win.
     */
    fun lineFirst(text: String, groupAssignee: Boolean, groupTeam: Boolean): QuickExtras {
        var out = this
        if (groupAssignee && Regex("(^|\\s)@\\S").containsMatchIn(text)) out = out.copy(assignee = ME)
        if (groupTeam && Regex("(^|\\s)\\+\\S").containsMatchIn(text)) out = out.copy(teamId = null)
        return out
    }

    companion object {
        const val ME = "*me"
    }
}

/**
 * Quick add (`QuickAdd.tsx`, LOOK.md 4.12): the line (the core reads dates, times, @people, #tags, +team, p1 to p4 and repeats),
 * a description, chips for Due date, Priority, assignee (Me), Team and Tags; Cancel and Add task (off until there is a
 * title). Tablets: a 560 wide card near the top; phones: a bottom sheet.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun QuickAddSheet(state: AppState, actions: ShellActions, q: QuickAddState) {
    val p = pal()
    val today = LocalToday.current
    val look = LocalLookEdit.current
    var text by remember { mutableStateOf(q.text) }
    var due by remember { mutableStateOf(q.dueDate) }
    // "Add task" under a group starts with the group's assignee (or Unassigned) and team.
    var extras by remember {
        mutableStateOf(
            QuickExtras(
                assignee = when {
                    q.unassigned -> null
                    q.assigneeId != null && q.assigneeId != state.user?.id -> q.assigneeId
                    else -> QuickExtras.ME
                },
                teamId = q.teamId,
            ),
        )
    }
    var groupAssignee by remember { mutableStateOf(q.unassigned || q.assigneeId != null) }
    var groupTeam by remember { mutableStateOf(q.teamId != null) }
    var picking by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    if (!look) LaunchedEffect(Unit) { try { focus.requestFocus() } catch (e: Exception) { } }
    // On a page (Q, the palette's New task) the task goes on it: the page's workspace, no workspace or audience chips.
    val pageId = q.pageId
    val pageTitle = pageId?.let { id -> state.tree?.pages?.firstOrNull { it.id == id }?.title }
    val taskWs = pageId?.let { state.workspaceOfPage(it) } ?: extras.workspaceId ?: state.newTaskWorkspaceId
    // Enter adds; Ctrl+Enter (a keyboard) adds and keeps the dialog open for the next one (QuickAdd.tsx).
    val submit: (Boolean) -> Unit = { another ->
        if (text.isNotBlank()) {
            actions.addQuickTaskWith(text, due, extras.lineFirst(text, groupAssignee, groupTeam), another)
            if (another) text = ""
        }
    }
    val sheet: @Composable () -> Unit = {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val phone = LocalPhone.current || maxWidth <= 760.dp
            Box(Modifier.fillMaxSize().background(Color(0x4D0A0A14)).tappable { actions.closeQuickAdd() })
            val shape = if (phone) RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp) else RoundedCornerShape(14.dp)
            Column(
                (if (phone) Modifier.align(Alignment.BottomCenter).fillMaxWidth() else Modifier.align(Alignment.TopCenter).padding(top = maxHeight * 0.12f).widthIn(max = 560.dp).fillMaxWidth())
                    .shadow(24.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                    .background(p.bgElevated, shape)
                    .border(1.dp, p.border, shape)
                    .tappable { }
                    .then(if (phone) Modifier.navigationBarsPadding().imePadding() else Modifier)
                    .padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 12.dp),
            ) {
                BasicTextField(
                    value = text, onValueChange = { text = it },
                    textStyle = WebType.style(17f, 500, 1.4f).copy(color = p.text),
                    cursorBrush = SolidColor(p.accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { submit(false) }),
                    modifier = Modifier.fillMaxWidth().focusRequester(focus).onPreviewKeyEvent { e ->
                        if (e.type == KeyEventType.KeyDown && (e.key == Key.Enter || e.key == Key.NumPadEnter) && !e.isShiftPressed) {
                            submit(e.isCtrlPressed || e.isMetaPressed)
                            true
                        } else {
                            false
                        }
                    },
                    decorationBox = { inner ->
                        Box {
                            if (text.isEmpty()) {
                                WText(if (phone) "e.g. Call Sam tomorrow 3pm p1" else "e.g. Review proposal tomorrow 3pm p1 @alex every week", 17f, p.textPlaceholder, weight = 500, lineHeight = 1.4f)
                            }
                            inner()
                        }
                    },
                )
                BasicTextField(
                    value = extras.description, onValueChange = { extras = extras.copy(description = it) },
                    textStyle = WebType.style(if (phone) 15f else 13.5f, 400, 1.5f).copy(color = p.text2),
                    cursorBrush = SolidColor(p.accent),
                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                    decorationBox = { inner ->
                        Box {
                            if (extras.description.isEmpty()) WText("Description", if (phone) 15f else 13.5f, p.textMuted, lineHeight = 1.5f)
                            inner()
                        }
                    },
                )
                FlowRow(Modifier.padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    // The page it goes on (not a menu: it was opened on that page).
                    if (pageId != null) QuickChip(phone, pageTitle?.ifEmpty { null } ?: "Untitled", false, { LIcon(Ic.fileText, 14.dp, p.text2) }, null)
                    val dueWords = Due.words(due, null, today)
                    QuickChip(phone, dueWords ?: "Due date", dueWords != null, { LIcon(Ic.calendarDays, 14.dp, p.text2) }) { picking = "due" }
                    val pr = extras.priority
                    QuickChip(phone, if (pr < 4) "Priority $pr" else "Priority", pr < 4, {
                        LIcon(if (pr < 4) Ic.flagFilled else Ic.flag, 14.dp, if (pr < 4) priorityColor(p, pr) else p.text2)
                    }) { picking = "priority" }
                    val who = when (val a = extras.assignee) {
                        QuickExtras.ME -> state.user
                        null -> null
                        else -> state.person(a)
                    }
                    QuickChip(phone, if (extras.assignee == QuickExtras.ME) "Me" else who?.name ?: "Unassigned", extras.assignee != QuickExtras.ME, {
                        if (who != null) Avatar(who, 14.dp) else LIcon(Ic.userRound, 14.dp, p.text2)
                    }) { picking = "assignee" }
                    val ws = taskWs
                    val wsTeams = state.teamsIn(ws)
                    val team = extras.teamId?.let { id -> wsTeams.firstOrNull { it.id == id } }
                    QuickChip(phone, team?.let { TaskEdit.teamLabel(it, wsTeams) } ?: "Team", team != null, { LIcon(Ic.users, 14.dp, p.text2) }) { picking = "team" }
                    val tagNames = extras.tagIds.mapNotNull { id -> state.tagsIn(ws).firstOrNull { it.id == id }?.name }
                    QuickChip(phone, if (tagNames.isEmpty()) "Tags" else tagNames.joinToString(", "), tagNames.isNotEmpty(), { LIcon(Ic.tag, 14.dp, p.text2) }) { picking = "tags" }
                    // Unified workspaces: where the task goes (several workspaces) and who sees it.
                    // Tasks across workspaces: "Add to" when more than one workspace can take the task (never a viewer's).
                    val targets = state.quickAddTargets
                    if (targets.asks && pageId == null) {
                        Box {
                            QuickChip(
                                phone, androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.tasks_quickAdd_workspace) + " " + (state.workspaceNamed(ws)?.name ?: ""),
                                extras.workspaceId != null, { LIcon(Ic.buildingComplex, 14.dp, p.text2) },
                            ) { picking = "workspace" }
                            com.notivelo.app.ui.tablet.Menu(picking == "workspace", { picking = null }) {
                                for (w in targets.workspaces) com.notivelo.app.ui.tablet.MenuRow(w.name, w.id == ws) {
                                    // Teams and tags belong to a workspace: those of the same name there carry over.
                                    extras = extras.inWorkspace(w.id, state).copy(workspaceId = w.id)
                                    picking = null
                                }
                            }
                        }
                    }
                    if (pageId == null) Box {
                        val seen = when (extras.audience) {
                            com.notivelo.core.TaskAudience.PRIVATE -> "Only me and assignee"
                            com.notivelo.core.TaskAudience.TEAM -> team?.let { "Team: " + it.name } ?: "A Team"
                            com.notivelo.core.TaskAudience.WORKSPACE -> "Everyone in " + (state.workspaceNamed(ws)?.name ?: "the workspace")
                        }
                        QuickChip(phone, seen, extras.audience != com.notivelo.core.TaskAudience.PRIVATE, { LIcon(if (extras.audience == com.notivelo.core.TaskAudience.PRIVATE) Ic.lock else Ic.eye, 14.dp, p.text2) }) { picking = "audience" }
                        com.notivelo.app.ui.tablet.Menu(picking == "audience", { picking = null }) {
                            com.notivelo.app.ui.tablet.MenuRow("Only me and the assignee", extras.audience == com.notivelo.core.TaskAudience.PRIVATE) {
                                extras = extras.copy(audience = com.notivelo.core.TaskAudience.PRIVATE)
                                picking = null
                            }
                            com.notivelo.app.ui.tablet.MenuRow("A Team…", extras.audience == com.notivelo.core.TaskAudience.TEAM) {
                                extras = extras.copy(audience = com.notivelo.core.TaskAudience.TEAM)
                                picking = if (extras.teamId == null) "team" else null
                            }
                            com.notivelo.app.ui.tablet.MenuRow("Everyone in " + (state.workspaceNamed(ws)?.name ?: "the workspace"), extras.audience == com.notivelo.core.TaskAudience.WORKSPACE) {
                                extras = extras.copy(audience = com.notivelo.core.TaskAudience.WORKSPACE)
                                picking = null
                            }
                        }
                    }
                }
                Box(Modifier.padding(top = 12.dp).fillMaxWidth().height(1.dp).background(p.border))
                Row(Modifier.padding(top = 12.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (!phone) WText(stringResource(R.string.quickAdd_keyHintCtrl), 12f, p.textMuted, lineHeight = 1f)
                    Spacer(Modifier.weight(1f))
                    val bshape = RoundedCornerShape(8.dp)
                    Box(
                        Modifier.height(44.dp).background(p.bg, bshape).border(1.dp, p.border, bshape).tappable { actions.closeQuickAdd() }.padding(horizontal = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) { WText("Cancel", if (phone) 15f else 13.5f, p.text, weight = 600, lineHeight = 1f) }
                    Box(
                        Modifier.height(44.dp).alpha(if (text.isBlank()) 0.5f else 1f).background(p.accentSolid, bshape)
                            .then(if (text.isBlank()) Modifier else Modifier.tappable { submit(false) }).padding(horizontal = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) { WText("Add task", if (phone) 15f else 13.5f, p.textOnAccent, weight = 600, lineHeight = 1f) }
                }
            }
        }
    }
    // The look scenes draw it in place (a dialog is another window, which the screenshots don't capture).
    if (look) {
        sheet()
    } else {
        Dialog(onDismissRequest = actions::closeQuickAdd, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) { sheet() }
    }
    val close = { picking = null }
    when (picking) {
        "due" -> DuePicker(due, today, { d -> due = d?.toString(); close() }, close, weekend = true)
        "priority" -> PriorityPicker(extras.priority, { n -> extras = extras.copy(priority = n); close() }, close)
        "assignee" -> AssigneePicker(state, if (extras.assignee == QuickExtras.ME) state.user?.id else extras.assignee, { id ->
            extras = extras.copy(assignee = if (id != null && id == state.user?.id) QuickExtras.ME else id)
            groupAssignee = false
            close()
        }, close, taskWs)
        "team" -> TeamPicker(state.teamsIn(taskWs), extras.teamId, { id -> extras = extras.copy(teamId = id); groupTeam = false; close() }, close)
        "tags" -> TagPicker(state, extras.tagIds, { ids -> extras = extras.copy(tagIds = ids) }, close, null, taskWs)
    }
}

/** A quick-add chip: 44 high on touch screens, 1 dp border, icon and label (a set chip in the text colour). */
@Composable
private fun QuickChip(phone: Boolean, label: String, set: Boolean, icon: @Composable () -> Unit, onClick: (() -> Unit)?) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier.height(44.dp).background(p.bg, shape).border(1.dp, p.border, shape).then(if (onClick != null) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = if (phone) 14.dp else 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        icon()
        WText(label, if (phone) 15f else 12.5f, if (set) p.text else p.text2, weight = 500, lineHeight = 1f)
    }
}
