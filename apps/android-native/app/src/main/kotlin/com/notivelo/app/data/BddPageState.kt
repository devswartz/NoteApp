package com.notivelo.app.data

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.notivelo.core.ContentNode
import com.notivelo.core.NodeKind
import kotlinx.coroutines.delay

/**
 * The BDD readout (docs/testing/bdd.md section 6), BDD mode only: an empty semantics node with testTag `bdd-page-state` whose state
 * description is `session=<bdd_session>;title=…;boxes=N;bullets=N;numbered=N;tables=N;images=N;tasks=N;printouts=N;ink=N;saved=0|1;caret=<box>:<line>:<col>|none;
 * caretTask=<task>:<offset>|none`, read from the open page's model (the boxes' sessions, the page view). Counts, caret and save state
 * only: what a person sees (text, menus, the badge) the driver checks on the real elements. The page scroll is the `page-scroll` node's
 * own scroll range.
 */
@Composable
fun BddPageState(state: AppState, backend: BddBackend, session: String) {
    // Recomputed on every app state change and every 100 ms (the boxes' sessions change without one).
    var tick by remember { mutableStateOf(0) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(100)
            tick++
        }
    }
    if (tick < 0) return
    val shown = "session=$session;" + try { describe(state, backend) } catch (e: Exception) { "error=${e.javaClass.simpleName}" }
    Box(Modifier.size(1.dp).semantics { stateDescription = shown }.testTag("bdd-page-state"))
}

private fun describe(state: AppState, backend: BddBackend): String {
    val view = state.page
    val pageId = state.pageId ?: return "title=;boxes=0;bullets=0;numbered=0;tables=0;images=0;tasks=0;printouts=0;ink=0;saved=1;caret=none;caretTask=none"
    val meta = state.tree?.pages?.firstOrNull { it.id == pageId }
    val info = backend.liveInfo(pageId)
    val nodes = info?.content.orEmpty().flatMap { it.nodes }
    fun count(k: NodeKind, inside: List<ContentNode>): Int = inside.sumOf { (if (it.kind == k) 1 else 0) + count(k, it.children) }
    fun items(list: NodeKind): Int = nodes.sumOf { countItems(it, list) }
    val editing = view?.editing
    val frame = try { editing?.engine?.render() } catch (e: Exception) { null }
    val caret = if (editing != null && frame != null) {
        val text = frame.view.text
        val head = frame.view.selection.head.toInt().coerceIn(0, text.length)
        val before = text.substring(0, head)
        val line = before.count { it == '\n' } + 1
        val col = head - (before.lastIndexOf('\n') + 1)
        "${editing.boxId}:$line:$col"
    } else "none"
    val caretTask = frame?.focusTaskId?.let { "$it:-1" } ?: "none"
    val saved = view != null && view.pageId == pageId && view.status == PageStatus.Synced && view.unsent == 0
    return listOf(
        "title=${meta?.title.orEmpty().replace(';', ',')}",
        "boxes=${info?.boxes?.size ?: 0}",
        "bullets=${items(NodeKind.BulletList)}",
        "numbered=${items(NodeKind.OrderedList)}",
        "tables=${count(NodeKind.Table, nodes)}",
        "images=${count(NodeKind.Image, nodes)}",
        "tasks=${count(NodeKind.TaskRef, nodes)}",
        "printouts=${backend.printoutCount(pageId)}",
        "ink=${view?.ink?.size ?: 0}",
        "saved=${if (saved) 1 else 0}",
        "caret=$caret",
        "caretTask=$caretTask",
        "trace=${BddHooks.traceText()}",
    ).joinToString(";")
}

/** List items directly in lists of [list]'s kind, at any depth. */
private fun countItems(n: ContentNode, list: NodeKind): Int =
    (if (n.kind == list) n.children.count { it.kind == NodeKind.ListItem } else 0) + n.children.sumOf { countItems(it, list) }
