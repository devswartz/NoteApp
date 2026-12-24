package com.notivelo.app.ui.pages

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.tappable
import com.notivelo.core.NotebookWorkspaceMove
import com.notivelo.core.Workspace

// "Move to workspace…" on a notebook's menu (the web's MoveNotebookDialog.tsx, Apple's MoveNotebookWorkspace.swift, Windows'
// MoveNotebookDialog.cs): pick another of your workspaces, see what the move changes (the core's dry run: people who lose access,
// teams removed, tasks unassigned, tags dropped), confirm. Nothing moves before "Move notebook".

/** The confirm step of a notebook move: where it goes and what the dry run said ([PagesState.notebookMove]). */
@Immutable
data class NotebookMovePlan(val workspaceId: String, val plan: NotebookWorkspaceMove)

/** Who may move a notebook where (pure; Apple's `moveNotebookTargets`, Windows' `NotebookMoveRules`). */
object NotebookMoveRules {
    /** Workspaces a notebook could move into: your others where you can add notebooks (member or above). */
    fun targets(workspaces: List<Workspace>, from: String?): List<Workspace> = workspaces.filter { it.id != from && it.role != "viewer" }

    /** The notebook menu's entry: Manage on it and another workspace to go to (the web's `canMoveWorkspace`). */
    fun canMove(manages: Boolean, from: String?, workspaces: List<Workspace>): Boolean = manages && targets(workspaces, from).isNotEmpty()

    /** A server from before the move call answers a bare 404 (no code): said plainly. */
    fun message(status: Int?, code: String?, text: String?): String =
        if (status == 404 && code == null) NotebookMoveText.OLD_SERVER else text?.takeIf { it.isNotBlank() } ?: "Could not move the notebook."
}

/** The words of the move dialog (the web's, as Apple's L10n `moveNotebook.*`). */
object NotebookMoveText {
    const val MENU = "Move to workspace…"
    const val OLD_SERVER = "This server can’t move notebooks between workspaces yet."
    const val NO_TARGETS = "You have no other workspace where you can add notebooks."
    const val NO_EFFECTS = "Everyone who can open it now still can."

    fun title(name: String) = "Move “$name” to workspace…"
    fun confirmTitle(name: String, to: String) = "Move “$name” to $to?"

    fun whatMoves(plan: NotebookWorkspaceMove): String {
        val n = plan.movedTasks.toInt()
        return when {
            n == 1 -> "All its sections, pages, attachments and its task move with it."
            n > 0 -> "All its sections, pages, attachments and its $n tasks move with it."
            else -> "All its sections, pages and attachments move with it."
        }
    }

    /** What the move changes, in the web's order: a bold lead (or none) and the sentence. */
    fun effects(plan: NotebookWorkspaceMove, to: String, from: String?): List<Pair<String?, String>> {
        val out = mutableListOf<Pair<String?, String>>()
        if (plan.removedAccess.isNotEmpty()) {
            val people = plan.removedAccess.joinToString(", ")
            out += "Losing access:" to (if (plan.removedAccess.size == 1) "$people isn’t in $to." else "$people aren’t in $to.")
        }
        if (plan.teamsRemovedFromSharing.isNotEmpty()) {
            out += "Team access removed:" to "${plan.teamsRemovedFromSharing.joinToString(", ")} (teams stay in ${from ?: "the old workspace"})."
        }
        if (plan.sharedWithWorkspace) out += null to "It’s shared with the whole workspace: everyone in $to will be able to open it."
        if (plan.unassigned.isNotEmpty()) {
            val n = plan.unassigned.size
            val list = plan.unassigned.take(5).joinToString(", ") { "“${it.title.ifEmpty { "Untitled" }}” (${it.name})" }
            out += (if (n == 1) "1 task unassigned:" else "$n tasks unassigned:") to list + (if (n > 5) ", and ${n - 5} more" else "")
        }
        if (plan.droppedTags.isNotEmpty()) out += "Tags removed from tasks" to "($to has no tag of that name): ${plan.droppedTags.joinToString(", ")}"
        val teams = plan.taskTeamsRemoved.toInt()
        if (teams > 0) out += null to (if (teams == 1) "1 task loses its team." else "$teams tasks lose their team.")
        return out
    }

    fun moved(name: String, to: String, lost: Int): String = when (lost) {
        0 -> "Moved “$name” to $to"
        1 -> "Moved “$name” to $to; 1 person no longer has access"
        else -> "Moved “$name” to $to; $lost people no longer have access"
    }
}

/** The indigo→violet workspace tile (as Settings > Workspaces and the web's `WorkspaceIcon`). */
@Composable
private fun WorkspaceTile(name: String) {
    Box(
        Modifier.size(18.dp).background(Brush.linearGradient(listOf(Color(0xFF6366F1), Color(0xFF8B5CF6))), RoundedCornerShape(5.dp)),
        contentAlignment = Alignment.Center,
    ) { WText(name.trim().take(1).uppercase(), 10f, Color.White, weight = 600) }
}

@Composable
internal fun MoveNotebookDialog(d: TreeDialog.MoveNotebook, name: String, state: AppState, pages: PagesActions) {
    val p = pal()
    val ps = state.pages
    val from = state.workspaceOfNotebook(d.id)
    val current = state.workspaceNamed(from)
    val planned = ps.notebookMove
    val to = planned?.let { state.workspaceNamed(it.workspaceId) }
    if (planned != null && to != null) {
        val items = NotebookMoveText.effects(planned.plan, to.name, current?.name)
        SettingsDialog(
            title = NotebookMoveText.confirmTitle(name, to.name),
            description = NotebookMoveText.whatMoves(planned.plan),
            onClose = { pages.close() },
            footer = {
                SettingsButton("Back", { pages.backFromNotebookMove() }, enabled = !ps.busy, modifier = Modifier.testTag("move-notebook-back"))
                Box(Modifier.padding(start = 8.dp))
                SettingsButton("Move notebook", { pages.moveNotebookToWorkspace(d.id, to.id) }, kind = ButtonKind.Primary, enabled = !ps.busy, modifier = Modifier.testTag("move-notebook-confirm"))
            },
        ) {
            Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState()).testTag("move-notebook-effects")) {
                if (items.isEmpty()) WText(NotebookMoveText.NO_EFFECTS, 13.5f, p.textMuted, lineHeight = 1.4f, maxLines = 4)
                for ((strong, text) in items) {
                    Row(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
                        WText("•", 13.5f, p.textMuted, Modifier.padding(end = 6.dp))
                        Column(Modifier.weight(1f)) {
                            if (strong != null) WText(strong, 13.5f, p.text, weight = 600, lineHeight = 1.4f, maxLines = 2)
                            WText(text, 13.5f, p.text, lineHeight = 1.4f, maxLines = 12)
                        }
                    }
                }
            }
            if (ps.error != null) WText(ps.error, 13f, p.danger, Modifier.padding(top = 8.dp).testTag("move-notebook-error"), lineHeight = 1.4f, maxLines = 3)
        }
        return
    }
    val targets = NotebookMoveRules.targets(state.workspaces, from)
    SettingsDialog(
        title = NotebookMoveText.title(name),
        description = null,
        onClose = { pages.close() },
        footer = { SettingsButton("Cancel", { pages.close() }, enabled = !ps.busy) },
    ) {
        Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) {
            if (current != null) {
                WText("Now in", 11.5f, p.textMuted, Modifier.padding(start = 8.dp, top = 8.dp, bottom = 4.dp), weight = 600)
                Row(Modifier.fillMaxWidth().alpha(0.6f).padding(horizontal = 8.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    WorkspaceTile(current.name)
                    WText(current.name, 14f, p.accent, Modifier.padding(start = 8.dp).weight(1f))
                    LIcon(Ic.check, 14.dp, p.accent)
                }
            }
            WText("Move to", 11.5f, p.textMuted, Modifier.padding(start = 8.dp, top = 8.dp, bottom = 4.dp), weight = 600)
            for (w in targets) {
                Row(
                    Modifier.fillMaxWidth().alpha(if (ps.busy) 0.45f else 1f)
                        .then(if (ps.busy) Modifier else Modifier.tappable { pages.planNotebookMove(d.id, w.id) })
                        .padding(horizontal = 8.dp, vertical = 8.dp).testTag("move-notebook-to-${w.id}"),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    WorkspaceTile(w.name)
                    WText(w.name, 14f, p.text, Modifier.padding(start = 8.dp).weight(1f))
                }
            }
            if (targets.isEmpty()) WText(NotebookMoveText.NO_TARGETS, 12.5f, p.textMuted, Modifier.padding(horizontal = 8.dp, vertical = 6.dp), lineHeight = 1.4f, maxLines = 3)
        }
        if (ps.error != null) WText(ps.error, 13f, p.danger, Modifier.padding(top = 8.dp).testTag("move-notebook-error"), lineHeight = 1.4f, maxLines = 3)
    }
}
