package com.notivelo.app.tasks

import com.notivelo.app.data.TaskList
import com.notivelo.app.ui.tasks.FilterKind
import com.notivelo.app.ui.tasks.Json
import com.notivelo.app.ui.tasks.TaskDueFilter
import com.notivelo.app.ui.tasks.TaskGrouping
import com.notivelo.app.ui.tasks.TaskSort
import com.notivelo.app.ui.tasks.TaskStatusFilter
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.app.ui.tasks.ViewQuery
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SavedViewsTest {
    @Test
    fun aViewRoundTrips() {
        val v = TaskView(
            status = TaskStatusFilter.Done, showCompleted = true, assignee = setOf("me", "u2"), assignedBy = setOf("me"), tags = setOf("t1"), noTags = setOf("t2"),
            teams = setOf("staff"), priority = setOf(1, 4), due = TaskDueFilter.Week, source = setOf("notes"), notebooks = setOf("nb"),
            sections = setOf("s"), includeSubteams = false, negated = setOf(FilterKind.Assignee, FilterKind.Team), q = "say \"hi\"\n",
            sort = TaskSort.Priority, group = TaskGrouping.Team,
        )
        val back = ViewQuery.decode(ViewQuery.encode(v, TaskList.All))
        assertEquals(v, back)
    }

    @Test
    fun readsTheWebsQuery() {
        val json = """{"filters":{"q":"","assignee":{"values":["me"],"not":false},"priority":{"values":["1","9"],"not":true},
            "due":"overdue","teamId":{"values":[],"not":true},"tagsAny":["a","b"],"status":"done","unknown":1},"sort":"title","group":"assignee"}"""
        val v = ViewQuery.decode(json)
        assertEquals(setOf("me"), v.assignee)
        assertEquals(setOf(1), v.priority)
        assertTrue(FilterKind.Priority in v.negated)
        // "not" with no values is no condition.
        assertFalse(FilterKind.Team in v.negated)
        assertEquals(TaskDueFilter.Overdue, v.due)
        assertEquals(setOf("a", "b"), v.tags)
        assertEquals(TaskStatusFilter.Done, v.status)
        assertEquals(TaskSort.Title, v.sort)
        assertEquals(TaskGrouping.Assignee, v.group)
    }

    @Test
    fun olderViewsAndBadValues() {
        // One value as a string ("any" is off), no Status: Open, or Completed when made from the old Completed view.
        val old = ViewQuery.decode("""{"filters":{"assignee":"u1","priority":"any","due":"soon"},"sort":"nope"}""")
        assertEquals(setOf("u1"), old.assignee)
        assertTrue(old.priority.isEmpty())
        assertEquals(TaskDueFilter.Any, old.due)
        assertEquals(TaskStatusFilter.Open, old.status)
        assertEquals(TaskSort.Due, old.sort)
        assertEquals(TaskStatusFilter.Done, ViewQuery.decode("""{"filters":{},"view":"completed"}""").status)
        assertEquals(TaskView(), ViewQuery.decode("not json"))
    }

    @Test
    fun aViewKeepsTheListItWasMadeIn() {
        for (list in TaskList.entries) {
            val json = ViewQuery.encode(TaskView.of(list), list)
            assertEquals(list, ViewQuery.baseOf(json))
            assertEquals(TaskView.of(list), ViewQuery.decode(json))
        }
        // Made before views had a base, or with one this app does not know: All tasks.
        assertEquals(TaskList.All, ViewQuery.baseOf("""{"filters":{}}"""))
        assertEquals(TaskList.All, ViewQuery.baseOf("""{"base":"someday"}"""))
        assertEquals(TaskList.All, ViewQuery.baseOf("not json"))
    }

    @Test
    fun statusAllIsOpenWithCompleted() {
        val v = ViewQuery.decode("""{"filters":{"status":"any"}}""")
        assertEquals(TaskStatusFilter.Open, v.status)
        assertTrue(v.showCompleted)
        assertTrue(ViewQuery.same(TaskView(status = TaskStatusFilter.Any), v))
        assertTrue(ViewQuery.decode("""{"filters":{},"showCompleted":true}""").showCompleted)
    }

    @Test
    fun plainAndSame() {
        // Plain is how the list itself starts: My Tasks by workspace and page, Today by day.
        for (list in TaskList.entries) assertTrue(list.name, ViewQuery.isPlain(TaskView.of(list), list))
        assertFalse(ViewQuery.isPlain(TaskView.of(TaskList.My).copy(group = TaskGrouping.Due), TaskList.My))
        assertFalse(ViewQuery.isPlain(TaskView.of(TaskList.Today).copy(showCompleted = true), TaskList.Today))
        assertFalse(ViewQuery.isPlain(TaskView(tags = setOf("x")), TaskList.All))
        assertTrue(ViewQuery.same(TaskView(tags = setOf("a", "b")), TaskView(tags = setOf("b", "a"))))
    }

    @Test
    fun jsonReadsAndWrites() {
        val v = Json.parse(""" { "a" : [1, -2.5e1, true, false, null, "xé\"\\"], "b": {} } """) as Map<*, *>
        assertEquals(listOf(1.0, -25.0, true, false, null, "xé\"\\"), v["a"])
        assertEquals(emptyMap<String, Any?>(), v["b"])
        assertNull(Json.parse("{\"a\":1} trailing"))
        assertNull(Json.parse("[1,"))
        assertEquals("\"a\\\"b\\n\"", Json.str("a\"b\n"))
        assertEquals("{\"k\":[\"v\"]}", Json.obj("k" to Json.arr(listOf(Json.str("v")))))
    }
}
