package com.notivelo.app.ui.page

/** A table cell's place in the grid: its first row and column and how many it spans. */
data class GridSlot(val row: Int, val col: Int, val colspan: Int, val rowspan: Int)

/**
 * Merged table cells (the web's prosemirror-tables `colspan` / `rowspan`): a row lists only the cells that start in it, so a
 * cell's column is the next one not covered by a cell above that spans down into this row.
 */
object TableGrid {
    /** The slots of the cells, row by row in document order, from each row's (colspan, rowspan) pairs. */
    fun slots(rows: List<List<Pair<Int, Int>>>): List<GridSlot> {
        val taken = HashSet<Pair<Int, Int>>()
        val out = ArrayList<GridSlot>()
        rows.forEachIndexed { r, cells ->
            var c = 0
            for ((cs0, rs0) in cells) {
                val cs = cs0.coerceAtLeast(1)
                val rs = rs0.coerceIn(1, rows.size - r)
                while ((r to c) in taken) c++
                out += GridSlot(r, c, cs, rs)
                for (dr in 0 until rs) for (dc in 0 until cs) taken += (r + dr) to (c + dc)
                c += cs
            }
        }
        return out
    }

    fun columns(slots: List<GridSlot>): Int = slots.maxOfOrNull { it.col + it.colspan } ?: 0
    fun rows(slots: List<GridSlot>): Int = slots.maxOfOrNull { it.row + it.rowspan } ?: 0

    /** Row heights: the tallest one-row cell of each row; a taller merged cell adds what it lacks to its last row. */
    fun rowHeights(slots: List<GridSlot>, heights: List<Int>, rows: Int): IntArray {
        val h = IntArray(rows)
        slots.forEachIndexed { i, s -> if (s.rowspan == 1) h[s.row] = maxOf(h[s.row], heights[i]) }
        slots.forEachIndexed { i, s ->
            if (s.rowspan > 1) {
                val have = (s.row until s.row + s.rowspan).sumOf { h[it] }
                if (heights[i] > have) h[s.row + s.rowspan - 1] += heights[i] - have
            }
        }
        return h
    }
}
