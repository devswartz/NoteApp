package com.notivelo.app.ui.page

import com.notivelo.core.Attr
import com.notivelo.core.AttrValue
import com.notivelo.core.ContentNode
import com.notivelo.core.NodeKind
import org.junit.Assert.assertEquals
import org.junit.Test

/** "Show completed tasks" off: which completed task lines are hidden, an open task never among them. */
class HiddenTasksTest {
    private fun task(id: String, vararg under: ContentNode) =
        ContentNode(NodeKind.TaskRef, listOf(Attr("taskId", AttrValue.Text(id))), emptyList(), under.toList(), emptyList())

    private fun block(kind: NodeKind, vararg under: ContentNode) = ContentNode(kind, emptyList(), emptyList(), under.toList(), emptyList())

    /** Ids starting with d are done, with o open; others aren't known here. */
    private fun hidden(vararg nodes: ContentNode) = HiddenTasks.of(nodes.toList()) { if (it.startsWith("d")) true else if (it.startsWith("o")) false else null }

    @Test fun aCompletedTaskIsHiddenWithItsNotes() {
        assertEquals(setOf("d1", "d3"), hidden(task("o1"), task("d1", block(NodeKind.Paragraph), task("d2")), task("o2", task("d3"))))
    }

    @Test fun anOpenTaskKeepsEveryTaskAboveItShown() {
        assertEquals(setOf("d3"), hidden(task("d1", task("d2", task("o1")), task("d3"))))
        assertEquals(emptySet<String>(), hidden(task("d1", block(NodeKind.BulletList, block(NodeKind.ListItem, task("o1"))))))
    }

    @Test fun aTaskNotKnownHereNeitherHidesNorKeeps() {
        assertEquals(setOf("d1"), hidden(task("x1"), task("d1", task("x2"))))
    }
}
