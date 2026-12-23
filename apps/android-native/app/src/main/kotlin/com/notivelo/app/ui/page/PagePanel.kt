package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.material3.Text
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.initialsColor
import com.notivelo.app.look.initialsOf
import com.notivelo.app.look.parseHex
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.pages.canEditPage
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.tappable
import com.notivelo.app.ui.tasks.TaskRow
import com.notivelo.core.CommentThread
import com.notivelo.core.PageMeta
import com.notivelo.core.WorkspaceMember

/** The comment anchor's yellow (LOOK.md: `rgba(234,179,8,.8)`). */
private val CommentLine = Color(0xCCEAB308)

/**
 * The page side panel (LOOK.md 4.11, `PagePanel` in `PageView.tsx`): Tasks on this page / Comments. Tablets: 320 wide on the
 * right, `--bg-subtle`, 1 dp left border, head 48. Phones: a bottom sheet (max 55 % of the height, `--bg-elevated`, radius
 * 16 16 0 0, a 36x4 grab handle).
 */
@Composable
fun PageSidePanel(state: AppState, meta: PageMeta, phone: Boolean, p: Palette, actions: ShellActions, modifier: Modifier = Modifier) {
    val which = PageComments.panel ?: return
    val shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)
    val outer = if (phone) {
        modifier.fillMaxWidth().background(p.bgElevated, shape).border(1.dp, p.border, shape)
    } else {
        modifier.width(320.dp).fillMaxHeight().background(p.bgSubtle).drawBehind {
            drawLine(p.border, Offset(0.5.dp.toPx(), 0f), Offset(0.5.dp.toPx(), size.height), strokeWidth = 1.dp.toPx())
        }
    }
    Column(outer.testTag("page-panel")) {
        if (phone) {
            Box(Modifier.fillMaxWidth().padding(top = 8.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(36.dp, 4.dp).background(p.border, RoundedCornerShape(2.dp)))
            }
        }
        Row(
            Modifier.fillMaxWidth().height(48.dp).hairline(p.border).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(Modifier.background(p.bgHover, RoundedCornerShape(8.dp)).padding(2.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                Segment("Tasks", Ic.circleCheck, which == "tasks", p, "panel-tasks") { PageComments.panel = "tasks" }
                Segment("Comments", Ic.messageSquare, which == "comments", p, "panel-comments") { PageComments.panel = "comments" }
            }
            Spacer(Modifier.weight(1f))
            Box(Modifier.size(28.dp).tappable { PageComments.panel = null }.testTag("panel-close"), contentAlignment = Alignment.Center) {
                LIcon(Ic.x, 16.dp, p.text2)
            }
        }
        val scroll = rememberScrollState()
        Column(
            Modifier.fillMaxWidth().then(if (phone) Modifier.heightIn(max = 420.dp) else Modifier.weight(1f)).verticalScroll(scroll),
        ) {
            if (which == "tasks") PageTasksBody(state, meta, phone, p, actions) else CommentsBody(state, meta.id, p, actions)
        }
    }
}

@Composable
private fun Segment(label: String, icon: Int, on: Boolean, p: Palette, tag: String, onClick: () -> Unit) {
    Row(
        Modifier.height(28.dp).background(if (on) p.bgElevated else Color.Transparent, RoundedCornerShape(6.dp))
            .tappable(onClick).padding(horizontal = 10.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        LIcon(icon, 14.dp, if (on) p.text else p.text2)
        WText(label, 13f, if (on) p.text else p.text2, weight = 500, lineHeight = 1f)
    }
}

// Tasks on this page ---------------------------------------------------------------------------------------------------

/** The page's tasks: "2/5 done", a 4 dp bar, the rows (as the task lists draw them). */
@Composable
private fun PageTasksBody(state: AppState, meta: PageMeta, phone: Boolean, p: Palette, actions: ShellActions) {
    val tasks = state.tasks.filter { it.pageId == meta.id && it.parentId == null }
    val done = tasks.count { it.done }
    Column(Modifier.fillMaxWidth().padding(8.dp)) {
        if (tasks.isEmpty()) {
            WText("No tasks on this page yet.", 12.5f, p.textMuted, Modifier.padding(4.dp), lineHeight = 1.5f, maxLines = 2)
            return@Column
        }
        WText("$done/${tasks.size} done", 12.5f, p.textMuted, Modifier.padding(horizontal = 4.dp))
        Spacer(Modifier.height(6.dp))
        Box(Modifier.padding(horizontal = 4.dp).fillMaxWidth().height(4.dp).background(p.border, RoundedCornerShape(2.dp))) {
            Box(Modifier.fillMaxWidth(done.toFloat() / tasks.size).height(4.dp).background(p.success, RoundedCornerShape(2.dp)))
        }
        Spacer(Modifier.height(8.dp))
        val today = LocalToday.current
        for (t in tasks) TaskRow(t, state, actions, phone, today)
    }
}

// Comments -------------------------------------------------------------------------------------------------------------

@Composable
private fun CommentsBody(state: AppState, pageId: String, p: Palette, actions: ShellActions) {
    val role = state.workspaces.firstOrNull { it.id == state.workspaceId }?.role
    // Starting, answering and resolving threads needs an editable page, as on the web (the server refuses the rest).
    val canComment = state.canEditPage(pageId)
    val isAdmin = role == "owner" || role == "admin"
    val pending = PageComments.pending
    val open = PageComments.threads.filter { !it.resolved }
    val resolved = PageComments.threads.filter { it.resolved }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (pending != null) Composer(pending, state.members, p)
        if (PageComments.loaded && PageComments.threads.isEmpty() && pending == null) {
            Row(Modifier.padding(horizontal = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                LIcon(Ic.messageSquare, 14.dp, p.textMuted, Modifier.padding(top = 2.dp))
                WText(
                    "No comments yet." + if (canComment) " Select text and choose Comment to start a thread." else "",
                    12.5f, p.textMuted, lineHeight = 1.5f, maxLines = 3,
                )
            }
        }
        for (t in open) ThreadCard(t, state, canComment, isAdmin, p, actions)
        if (resolved.isNotEmpty()) {
            GhostButton("${if (PageComments.showResolved) "Hide" else "Show"} ${resolved.size} resolved", p, "comments-resolved") {
                PageComments.showResolved = !PageComments.showResolved
            }
        }
        if (PageComments.showResolved) for (t in resolved) ThreadCard(t, state, canComment, isAdmin, p, actions)
    }
}

@Composable
private fun ThreadShell(active: Boolean, resolved: Boolean, p: Palette, tag: String, onTap: (() -> Unit)?, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    Column(
        Modifier.fillMaxWidth().alpha(if (resolved) 0.7f else 1f).background(p.bg, shape)
            .border(if (active) 2.dp else 1.dp, if (active) p.accent else p.border, shape)
            .then(if (onTap != null) Modifier.tappable(onTap) else Modifier)
            .padding(10.dp).testTag(tag),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) { content() }
}

@Composable
private fun Quote(text: String, p: Palette, modifier: Modifier = Modifier) {
    Box(
        modifier.drawBehind { drawRect(CommentLine, size = androidx.compose.ui.geometry.Size(3.dp.toPx(), size.height)) }.padding(start = 11.dp),
    ) { WText(text, 12f, p.textMuted, lineHeight = 1.4f) }
}

@Composable
private fun Composer(pending: PendingComment, members: List<WorkspaceMember>, p: Palette) {
    var body by remember(pending.threadId) { mutableStateOf(TextFieldValue("")) }
    ThreadShell(true, false, p, "comment-composer", null) {
        Quote(pending.quote, p)
        MentionField(body, { body = it }, "Add a comment… (@ to mention)", members, p, true)
        Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
            SmallButton("Cancel", false, true, p, "comment-cancel", null) { PageComments.cancelPending() }
            SmallButton("Comment", true, body.text.isNotBlank(), p, "comment-submit", null) { PageComments.submitPending(body.text) }
        }
    }
}

@Composable
private fun ThreadCard(t: CommentThread, state: AppState, canComment: Boolean, isAdmin: Boolean, p: Palette, actions: ShellActions) {
    val active = t.id == PageComments.activeId
    val meId = state.user?.id
    val who = { id: String? -> state.members.firstOrNull { it.id == id } }
    var reply by remember(t.id) { mutableStateOf(TextFieldValue("")) }
    var editing by remember(t.id) { mutableStateOf<String?>(null) }
    var draft by remember(t.id) { mutableStateOf(TextFieldValue("")) }
    var menu by remember(t.id) { mutableStateOf<String?>(null) }
    var confirmDelete by remember(t.id) { mutableStateOf(false) }
    val now = LocalNow.current
    ThreadShell(active, t.resolved, p, "comment-thread-${t.id}", if (active) null else ({ PageComments.activeId = t.id })) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Quote(t.quote.ifEmpty { "(text removed)" }, p, Modifier.weight(1f))
            if (canComment) {
                IconButton(if (t.resolved) Ic.rotateCcw else Ic.check, p, "comment-resolve") { actions.comments(CommentOp.Resolve(t.id, !t.resolved)) }
            }
            if (canComment && (t.createdBy == meId || isAdmin)) {
                IconButton(Ic.trash, p, "comment-delete-thread") { confirmDelete = true }
            }
        }
        if (confirmDelete) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                WText("Delete this whole thread? The comment and all its replies are removed.", 12.5f, p.text, lineHeight = 1.4f, maxLines = 3)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    SmallButton("Cancel", false, true, p, "comment-delete-cancel", null) { confirmDelete = false }
                    SmallButton("Delete thread", true, true, p, "comment-delete-confirm", p.danger) {
                        confirmDelete = false
                        actions.comments(CommentOp.DeleteThread(t.id))
                    }
                }
            }
        }
        if (t.resolved) {
            val r = who(t.resolvedBy)
            WText("Resolved ${if (r != null) "by ${r.name} " else ""}${t.resolvedAt?.let { relativeTime(it, now) } ?: ""}", 12.5f, p.textMuted)
        }
        for (c in t.comments) {
            val author = who(c.authorId)
            val mine = c.authorId == meId
            Column {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    MemberAvatar(author, 20f)
                    WText(author?.name ?: "Former member", 12.5f, p.text, weight = 600)
                    WText(relativeTime(c.createdAt, now) + if (c.editedAt != null) " · edited" else "", 12.5f, p.textMuted, Modifier.weight(1f))
                    if (canComment && (mine || isAdmin)) {
                        IconButton(Ic.ellipsis, p, "comment-actions") { menu = if (menu == c.id) null else c.id }
                    }
                }
                if (menu == c.id) {
                    Row(Modifier.padding(start = 28.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (mine) {
                            GhostButton("Edit", p, "comment-edit") {
                                editing = c.id
                                draft = TextFieldValue(c.body, TextRange(c.body.length))
                                menu = null
                            }
                        }
                        GhostButton("Delete", p, "comment-delete") {
                            menu = null
                            actions.comments(CommentOp.Delete(t.pageId, t.id, c.id))
                        }
                    }
                }
                if (editing == c.id) {
                    Column(Modifier.padding(top = 4.dp)) {
                        MentionField(draft, { draft = it }, "", state.members, p, true)
                        Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                            SmallButton("Cancel", false, true, p, "comment-edit-cancel", null) { editing = null }
                            SmallButton("Save", true, draft.text.isNotBlank(), p, "comment-edit-save", null) {
                                actions.comments(CommentOp.Edit(c.id, draft.text.trim()))
                                editing = null
                            }
                        }
                    }
                } else {
                    CommentBody(c.body, meId, p, Modifier.padding(start = 28.dp, top = 4.dp))
                }
            }
        }
        if (canComment && active) {
            MentionField(reply, { reply = it }, if (t.resolved) "Reply to reopen…" else "Reply… (@ to mention)", state.members, p, false)
            if (reply.text.isNotBlank()) {
                Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.End) {
                    SmallButton("Reply", true, true, p, "comment-reply", null) {
                        actions.comments(CommentOp.Reply(t.id, reply.text.trim()))
                        reply = TextFieldValue("")
                    }
                }
            }
        }
    }
}

/** A comment's text with mentions as chips (`.mention`; you: `.is-me`). */
@Composable
private fun CommentBody(body: String, meId: String?, p: Palette, modifier: Modifier = Modifier) {
    val text = buildAnnotatedString {
        for (part in CommentMentions.parts(body)) when (part) {
            is CommentMentions.Part.Text -> append(part.text)
            is CommentMentions.Part.Mention -> withStyle(
                SpanStyle(color = p.accent, background = if (part.userId == meId) p.accentSoft else p.bgHover),
            ) { append("@${part.name}") }
        }
    }
    Text(text, modifier, style = WebType.style(14f, 400, 1.5f).copy(color = p.text))
}

/** The comment input (`.comment-input`, min 60 high) with the `@` people menu under it. */
@Composable
private fun MentionField(
    value: TextFieldValue,
    onValue: (TextFieldValue) -> Unit,
    placeholder: String,
    members: List<WorkspaceMember>,
    p: Palette,
    autoFocus: Boolean,
) {
    val focus = remember { FocusRequester() }
    if (autoFocus) LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    val shape = RoundedCornerShape(8.dp)
    Column {
        Box(Modifier.fillMaxWidth().heightIn(min = 60.dp).background(p.bgElevated, shape).border(1.dp, p.border, shape).padding(8.dp)) {
            if (value.text.isEmpty() && placeholder.isNotEmpty()) WText(placeholder, 14f, p.textPlaceholder, lineHeight = 1.5f)
            BasicTextField(
                value = value,
                onValueChange = onValue,
                textStyle = WebType.style(14f, 400, 1.5f).copy(color = p.text),
                cursorBrush = SolidColor(p.accent),
                modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("comment-input"),
            )
        }
        val q = if (value.selection.collapsed) CommentMentions.query(value.text, value.selection.start) else null
        val people = q?.let { CommentMentions.matches(members, it.second) }.orEmpty()
        if (q != null && people.isNotEmpty()) {
            val menuShape = RoundedCornerShape(8.dp)
            Column(Modifier.padding(top = 4.dp).fillMaxWidth().background(p.bgElevated, menuShape).border(1.dp, p.border, menuShape).padding(4.dp)) {
                for (m in people) {
                    Row(
                        Modifier.fillMaxWidth().height(32.dp).tappable {
                            val (t, caret) = CommentMentions.insert(value.text, q.first, value.selection.start, m)
                            onValue(TextFieldValue(t, TextRange(caret)))
                        }.padding(horizontal = 6.dp).testTag("comment-mention-${m.id}"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MemberAvatar(m, 20f)
                        WText(m.name, 13f, p.text)
                        WText(m.email, 12f, p.textMuted, Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun MemberAvatar(m: WorkspaceMember?, size: Float) {
    val color = parseHex(m?.color ?: "#999999")
    Box(Modifier.size(size.dp).background(color, CircleShape), contentAlignment = Alignment.Center) {
        WText(initialsOf(m?.name ?: "Former member"), size * 0.42f, initialsColor(color), weight = 600, lineHeight = 1f)
    }
}

@Composable
private fun IconButton(icon: Int, p: Palette, tag: String, onClick: () -> Unit) {
    Box(Modifier.size(26.dp).tappable(onClick).testTag(tag), contentAlignment = Alignment.Center) { LIcon(icon, 15.dp, p.text2) }
}

@Composable
private fun GhostButton(label: String, p: Palette, tag: String, onClick: () -> Unit) {
    Box(Modifier.height(28.dp).tappable(onClick).padding(horizontal = 8.dp).testTag(tag), contentAlignment = Alignment.Center) {
        WText(label, 13f, p.text2, weight = 500, lineHeight = 1f)
    }
}

/** `.btn-sm`: primary (accent fill, white) or secondary (elevated, border); dimmed and inert when not [enabled]. */
@Composable
private fun SmallButton(label: String, primary: Boolean, enabled: Boolean, p: Palette, tag: String, fill: Color?, onClick: () -> Unit) {
    val shape = RoundedCornerShape(8.dp)
    Box(
        Modifier.height(28.dp).alpha(if (enabled) 1f else 0.5f)
            .background(if (primary) fill ?: p.accentSolid else p.bgElevated, shape)
            .then(if (primary) Modifier else Modifier.border(1.dp, p.border, shape))
            .then(if (enabled) Modifier.tappable(onClick) else Modifier)
            .padding(horizontal = 10.dp).testTag(tag),
        contentAlignment = Alignment.Center,
    ) { WText(label, 13f, if (primary) Color.White else p.text, weight = 500, lineHeight = 1f) }
}
