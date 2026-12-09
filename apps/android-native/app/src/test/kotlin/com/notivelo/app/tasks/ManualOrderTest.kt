package com.notivelo.app.tasks

import com.notivelo.app.data.TaskList
import com.notivelo.app.data.TaskModelRules
import com.notivelo.app.data.TaskModelState
import com.notivelo.app.ui.tasks.DeviceOrder
import com.notivelo.app.ui.tasks.DeviceOrders
import com.notivelo.app.ui.tasks.Json
import com.notivelo.app.ui.tasks.ManualOrder
import com.notivelo.app.ui.tasks.TaskSort
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.app.ui.tasks.ViewQuery
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ManualOrderTest {
    private fun t(id: String, due: Int? = null) = TaskFixtures.task(id, due = due)

    @Test
    fun rowsFollowTheOrderThenTheRestByDueDate() {
        val list = listOf(t("a", 3), t("b", 1), t("c", 0), t("d", 2))
        assertEquals(listOf("d", "a", "c", "b"), ManualOrder.apply(list, listOf("d", "gone", "a")).map { it.id })
        assertEquals(listOf("c", "b", "d", "a"), ManualOrder.apply(list, emptyList()).map { it.id })
        assertEquals(listOf("a", "c", "b", "d"), TaskView.sorted(list, TaskSort.Manual, listOf("a", "c")).map { it.id })
    }

    @Test
    fun theFingersHeightPicksTheGap() {
        val rows = listOf(0f..10f, 10f..20f, 20f..30f)
        assertEquals(0, ManualOrder.gap(rows, 2f))
        assertEquals(1, ManualOrder.gap(rows, 8f))
        assertEquals(1, ManualOrder.gap(rows, 12f))
        assertEquals(3, ManualOrder.gap(rows, 28f))
        assertEquals(0, ManualOrder.gap(rows, -40f))
        assertEquals(3, ManualOrder.gap(rows, 90f))
        assertEquals(0, ManualOrder.gap(emptyList(), 5f))
    }

    @Test
    fun movesStayInTheGroupAndADropInPlaceDoesNothing() {
        val g = listOf("a", "b", "c")
        assertEquals(listOf("b", "c", "a"), ManualOrder.moveTo(g, "a", 2))
        assertEquals(listOf("c", "a", "b"), ManualOrder.moveTo(g, "c", 0))
        assertNull(ManualOrder.moveTo(g, "b", 1))
        assertEquals(listOf("b", "a", "c"), ManualOrder.step(g, "b", -1))
        assertNull(ManualOrder.step(g, "a", -1))
        assertNull(ManualOrder.step(g, "c", 1))
        assertEquals(listOf("x", "y", "z", "q"), ManualOrder.merged(listOf("x", "y"), listOf("y", "z", "x", "q")))
        assertEquals(ManualOrder.MAX, ManualOrder.merged((0 until 2000).map { "t$it" }, emptyList()).size)
    }

    @Test
    fun builtInViewsAreKeyedByWorkspaceAndBase() {
        assertEquals("w1:today", ManualOrder.builtInKey("w1", TaskList.Today))
        assertEquals("w1:my", ManualOrder.builtInKey("w1", TaskList.My))
        val all = mapOf("w1:all" to DeviceOrder(true, listOf("a", "b")), "view:v" to DeviceOrder(false, emptyList()))
        assertEquals(all, DeviceOrders.decode(DeviceOrders.encode(all)))
        assertEquals(emptyMap<String, DeviceOrder>(), DeviceOrders.decode("not json"))
    }

    @Test
    fun aSavedViewsOrderIsPatchedIntoItsQueryKeepingOtherFields() {
        val stored = """{"filters":{"q":"x"},"sort":"due","group":"none","base":"my","layout":"board","showCompleted":true,"extra":{"n":2.5}}"""
        val patched = ViewQuery.withOrder(stored, listOf("t1", "t2"))!!
        val m = Json.parse(patched) as Map<*, *>
        assertEquals("manual", m["sort"])
        assertEquals(listOf("t1", "t2"), m["order"])
        assertEquals("my", m["base"])
        assertEquals("board", m["layout"])
        assertEquals(true, m["showCompleted"])
        assertEquals(mapOf("n" to 2.5), m["extra"])
        val v = ViewQuery.decode(patched)
        assertEquals(TaskSort.Manual, v.sort)
        assertEquals(listOf("t1", "t2"), v.order)
        assertNull(ViewQuery.withOrder("[1]", listOf("a")))
    }

    @Test
    fun shiftClickPicksTheRangeFromTheLastPick() {
        val order = listOf("a", "b", "c", "d", "e")
        var s = TaskModelState()
        s = TaskModelRules.range(s, order, "b", "p") // nothing picked: just b
        assertEquals(listOf("b"), s.picks("p"))
        s = TaskModelRules.range(s, order, "d", "p")
        assertEquals(listOf("b", "c", "d"), s.picks("p"))
        s = TaskModelRules.range(s, order, "a", "p")
        assertEquals(setOf("a", "b", "c", "d"), s.picks("p").toSet())
        assertEquals("a", s.picks("p").last())
    }
}
