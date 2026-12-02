package com.notivelo.app.look

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.android.resources.Density
import com.notivelo.app.data.AppState
import com.notivelo.app.data.NoActions
import com.notivelo.app.ui.page.CommentResult
import com.notivelo.app.ui.page.PageComments
import com.notivelo.app.ui.page.PageSidePanel
import com.notivelo.app.ui.page.PendingComment
import com.notivelo.core.CommentThread
import com.notivelo.core.PageMeta
import com.notivelo.core.ThreadComment
import com.notivelo.core.WorkspaceMember
import org.junit.After
import org.junit.Rule
import org.junit.Test

/**
 * The page side panel's Comments (b4 editor rows): threads, a mention chip, a resolved thread, the composer. Not reference
 * states (the web's comments panel has no reference shot), so collect-shots.py leaves them out of the pairs; compare by eye
 * with LOOK.md 4.11 and `collab.css`.
 */
class PagePanelShots {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5.copy(screenWidth = 780, screenHeight = 1000, xdpi = 320, ydpi = 320, density = Density.XHIGH, softButtons = false),
        theme = "android:Theme.Material.Light.NoActionBar",
    )

    private val sam = "11111111-2222-3333-4444-555555555555"
    private val members = listOf(
        WorkspaceMember("u1", "Demo User", "demo@example.com", "#f59e0b", "owner"),
        WorkspaceMember(sam, "Sam Lee", "sam@example.com", "#10b981", "member"),
    )
    private val meta = PageMeta(id = "p1", sectionId = "s1", title = "Plan", icon = null, position = 1.0, updatedAt = "2026-12-01T10:00:00Z", locked = false)

    private fun c(id: String, thread: String, author: String, body: String) =
        ThreadComment(id = id, threadId = thread, authorId = author, body = body, createdAt = "2026-12-01T10:00:00Z", editedAt = null)

    private fun shot(mode: ThemeMode, pending: Boolean) {
        PageComments.resetForTests()
        PageComments.show("p1")
        PageComments.apply(
            CommentResult.Loaded(
                "p1",
                listOf(
                    CommentThread(
                        id = "t1", pageId = "p1", workspaceId = "w1", quote = "Search feels slow on big pages", createdBy = "u1",
                        createdAt = "2026-12-01T10:00:00Z", resolved = false, resolvedAt = null, resolvedBy = null,
                        comments = listOf(c("c1", "t1", "u1", "Can we index titles first? @[Sam Lee]($sam)"), c("c2", "t1", sam, "Yes, on it.")),
                    ),
                    CommentThread(
                        id = "t2", pageId = "p1", workspaceId = "w1", quote = "Ship on Friday", createdBy = sam,
                        createdAt = "2026-12-01T09:00:00Z", resolved = true, resolvedAt = "2026-12-01T11:00:00Z", resolvedBy = "u1",
                        comments = listOf(c("c3", "t2", sam, "Friday works.")),
                    ),
                ),
            ),
        )
        PageComments.activeId = "t1"
        PageComments.showResolved = true
        PageComments.panel = "comments"
        if (pending) {
            PageComments.activeId = null
            PageComments.setPendingForTests(PendingComment("p1", "t3", "the launch checklist"))
        }
        val state = AppState(members = members)
        paparazzi.snapshot {
            NotiveloTheme(mode) {
                Box(Modifier.fillMaxSize().background(pal().bg), contentAlignment = Alignment.TopEnd) {
                    PageSidePanel(state, meta, false, pal(), NoActions)
                }
            }
        }
    }

    @After fun reset() = PageComments.resetForTests()

    @Test fun comments_panel() = shot(ThemeMode.Light, false)
    @Test fun comments_panel_composer() = shot(ThemeMode.Light, true)
    @Test fun dark_comments_panel() = shot(ThemeMode.Dark, false)
}
