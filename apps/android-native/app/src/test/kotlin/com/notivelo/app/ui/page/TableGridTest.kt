package com.notivelo.app.ui.page

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class TableGridTest {
    @Test fun mergedCellsTakeTheirSlots() {
        // | A (2 wide)  | B (2 high) |
        // | C | D       |            |
        // | E | F       | G          |
        val rows = listOf(
            listOf(2 to 1, 1 to 2),
            listOf(1 to 1, 1 to 1),
            listOf(1 to 1, 1 to 1, 1 to 1),
        )
        val s = TableGrid.slots(rows)
        assertEquals(
            listOf(
                GridSlot(0, 0, 2, 1), GridSlot(0, 2, 1, 2),
                GridSlot(1, 0, 1, 1), GridSlot(1, 1, 1, 1),
                GridSlot(2, 0, 1, 1), GridSlot(2, 1, 1, 1), GridSlot(2, 2, 1, 1),
            ),
            s,
        )
        assertEquals(3, TableGrid.columns(s))
        assertEquals(3, TableGrid.rows(s))
    }

    @Test fun aRowspanPastTheTableIsCut() {
        val s = TableGrid.slots(listOf(listOf(1 to 5), listOf(1 to 1)))
        assertEquals(GridSlot(0, 0, 1, 2), s[0])
        assertEquals(GridSlot(1, 1, 1, 1), s[1])
    }

    @Test fun aTallMergedCellGrowsItsLastRow() {
        val s = listOf(GridSlot(0, 0, 1, 2), GridSlot(0, 1, 1, 1), GridSlot(1, 1, 1, 1))
        assertArrayEquals(intArrayOf(20, 20), TableGrid.rowHeights(s, listOf(30, 20, 20), 2))
        assertArrayEquals(intArrayOf(20, 50), TableGrid.rowHeights(s, listOf(70, 20, 20), 2))
    }
}
