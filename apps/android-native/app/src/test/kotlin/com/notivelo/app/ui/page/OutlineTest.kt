package com.notivelo.app.ui.page

import com.notivelo.app.look.callout
import com.notivelo.app.look.h
import com.notivelo.app.look.p
import com.notivelo.core.BoxContent
import org.junit.Assert.assertEquals
import org.junit.Test

class OutlineTest {
    private val placed = listOf(
        PlacedBox("b", 40f, 400f, 300f, 1.0),
        PlacedBox("a", 40f, 100f, 300f, 0.0),
    )
    private val content = mapOf(
        "a" to BoxContent("a", listOf(h(1, "Plan"), p("x"), h(2, "  "), callout("💡", h(3, "Inside")))),
        "b" to BoxContent("b", listOf(h(2, "Later"))),
    )

    @Test fun headingsInReadingOrderSkippingEmptyOnes() {
        val items = PageOutline.items(placed, content)
        assertEquals(
            listOf(PageHeading("a", 0, 1, "Plan"), PageHeading("a", 1, 3, "Inside"), PageHeading("b", 0, 2, "Later")),
            items,
        )
    }

    @Test fun activeHeadingFollowsTheScroll() {
        val items = PageOutline.items(placed, content)
        val tops = placed.associate { it.id to it.y }
        assertEquals(0, PageOutline.active(items, tops, 0f))
        assertEquals(0, PageOutline.active(items, tops, 10f))
        assertEquals(2, PageOutline.active(items, tops, 320f))
    }
}
