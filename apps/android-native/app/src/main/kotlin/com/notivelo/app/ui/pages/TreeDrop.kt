package com.notivelo.app.ui.pages

import com.notivelo.app.data.TreeIndex

/** Where on a row a drop lands: above it, onto it (into a section), below it. */
enum class DropZone { Before, Into, After }

/** What a drop asks the core for: the same calls as the Move dialog, with the place among the new siblings. */
sealed interface TreeMove {
    data class Page(val id: String, val sectionId: String, val index: Int?) : TreeMove
    data class Section(val id: String, val notebookId: String, val parentId: String?, val index: Int?) : TreeMove
}

/**
 * Drag to reorder in the sections tree (the web's `treeDnd.ts`): the zone under the finger, and the move a drop makes. Pure, for the JVM tests.
 * A page can go before or after another page, or onto a section (its end). A section goes before or after another section, or onto one (inside it, last);
 * a page row does not take a section (treeDnd.ts `accepts`: a page takes only pages). Moves the server would refuse (into itself, past three levels) and moves that change nothing give null.
 */
object TreeDrop {
    /** Sections take three bands (top 30%, middle, bottom 30%, as the web's treeDnd.ts); pages two halves. */
    fun zone(kind: NodeKind, y: Float, top: Float, bottom: Float): DropZone {
        val h = (bottom - top).coerceAtLeast(1f)
        val f = ((y - top) / h).coerceIn(0f, 1f)
        return if (kind == NodeKind.Section) when {
            f < 0.3f -> DropZone.Before
            f > 0.7f -> DropZone.After
            else -> DropZone.Into
        } else if (f < 0.5f) DropZone.Before else DropZone.After
    }

    /** [noOps]: also give the move when it would leave the row where it is (for [accepted]; a drop does not make those). */
    fun resolve(index: TreeIndex, dragKind: NodeKind, dragId: String, targetKind: NodeKind, targetId: String, zone: DropZone, noOps: Boolean = false): TreeMove? {
        if (dragKind == targetKind && dragId == targetId) return null
        return when (dragKind) {
            NodeKind.Page -> page(index, dragId, targetKind, targetId, zone, noOps)
            NodeKind.Section -> section(index, dragId, targetKind, targetId, zone, noOps)
            NodeKind.Notebook -> null
        }
    }

    /**
     * Where the drop mark goes while the drag is over a row: [zone] when a drop there is taken, null when it is refused (the row
     * itself, a section into itself or past three levels), so a refused drop never looks accepted (treeDnd.ts `dropProps`).
     * A section over the middle of one it cannot nest under goes before or after it instead, by the half it is over
     * ([upperHalf]), as on the web. A place that changes nothing is still a place: only refused drops lose the mark.
     */
    fun accepted(index: TreeIndex, dragKind: NodeKind, dragId: String, targetKind: NodeKind, targetId: String, zone: DropZone, upperHalf: Boolean): DropZone? {
        if (resolve(index, dragKind, dragId, targetKind, targetId, zone, noOps = true) != null) return zone
        if (dragKind == NodeKind.Section && targetKind == NodeKind.Section && zone == DropZone.Into) {
            val beside = if (upperHalf) DropZone.Before else DropZone.After
            if (resolve(index, dragKind, dragId, targetKind, targetId, beside, noOps = true) != null) return beside
        }
        return null
    }

    private fun page(index: TreeIndex, id: String, targetKind: NodeKind, targetId: String, zone: DropZone, noOps: Boolean): TreeMove? {
        val moving = index.page(id) ?: return null
        when (targetKind) {
            NodeKind.Page -> {
                val target = index.page(targetId) ?: return null
                val section = index.section(target.sectionId) ?: return null
                val before = index.pages(section).map { it.id }
                val others = before.filter { it != id }
                val at = others.indexOf(targetId)
                if (at < 0) return null
                val to = if (zone == DropZone.After) at + 1 else at
                val after = others.toMutableList().apply { add(to, id) }
                return if (!noOps && moving.sectionId == section.id && after == before) null else TreeMove.Page(id, section.id, to)
            }
            NodeKind.Section -> {
                val section = index.section(targetId) ?: return null
                val before = index.pages(section).map { it.id }
                if (!noOps && moving.sectionId == section.id && before.lastOrNull() == id) return null
                return TreeMove.Page(id, section.id, null)
            }
            NodeKind.Notebook -> return null
        }
    }

    private fun section(index: TreeIndex, id: String, targetKind: NodeKind, targetId: String, zone: DropZone, noOps: Boolean): TreeMove? {
        val moving = index.section(id) ?: return null
        val targetSection = when (targetKind) {
            NodeKind.Section -> index.section(targetId)
            // A page row takes only pages (the web's `accepts`): a section let go over one stays where it was.
            NodeKind.Page, NodeKind.Notebook -> null
        } ?: return null
        if (targetSection.id == id || TreeRules.isInside(index, targetSection, moving)) return null
        val height = TreeRules.subtreeHeight(index, moving)
        // Into a section: last among its subsections, one level down.
        if (zone == DropZone.Into) {
            if (TreeRules.sectionDepth(index, targetSection) + 1 + height > TreeRules.MAX_SECTION_DEPTH) return null
            if (!noOps && moving.parentId == targetSection.id && index.sections(targetSection).lastOrNull()?.id == id) return null
            return TreeMove.Section(id, targetSection.notebookId, targetSection.id, null)
        }
        val parent = index.section(targetSection.parentId)
        if (parent != null && TreeRules.sectionDepth(index, parent) + 1 + height > TreeRules.MAX_SECTION_DEPTH) return null
        val siblings = if (parent != null) index.sections(parent) else index.notebook(targetSection.notebookId)?.let { index.sections(it) } ?: return null
        val before = siblings.map { it.id }
        val others = before.filter { it != id }
        val at = others.indexOf(targetSection.id)
        if (at < 0) return null
        val to = if (zone == DropZone.After) at + 1 else at
        val after = others.toMutableList().apply { add(to, id) }
        val sameParent = moving.parentId == targetSection.parentId && moving.notebookId == targetSection.notebookId
        return if (!noOps && sameParent && after == before) null else TreeMove.Section(id, targetSection.notebookId, parent?.id, to)
    }
}
