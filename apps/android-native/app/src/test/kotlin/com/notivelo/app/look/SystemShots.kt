package com.notivelo.app.look

import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.android.resources.Density
import com.notivelo.app.R
import com.notivelo.app.system.TodayFeed
import com.notivelo.app.system.TodayItem
import com.notivelo.app.system.TodaySnapshot
import com.notivelo.app.ui.pages.MenuCardBox
import com.notivelo.app.ui.system.SHARE_TITLE
import com.notivelo.app.ui.system.ShareChoices
import org.junit.Rule
import org.junit.Test
import java.time.LocalDate

/**
 * b5 system rows: the share target's chooser (phone sheet, tablet card) and the Today widget's layout. Not reference
 * states (the web has neither), so collect-shots.py leaves them out of the pairs; compare by eye with LOOK.md 7 (menus)
 * and today's widget (apps/mobile/android today_widget.xml).
 */
class SystemShots {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5.copy(screenWidth = 780, screenHeight = 900, xdpi = 320, ydpi = 320, density = Density.XHIGH, softButtons = false),
        theme = "android:Theme.Material.Light.NoActionBar",
    )

    private fun chooser(phone: Boolean, canWrite: Boolean, mode: ThemeMode = ThemeMode.Light) = paparazzi.snapshot {
        NotiveloTheme(mode) {
            Box(Modifier.background(pal().bg).padding(16.dp)) {
                MenuCardBox(SHARE_TITLE, phone) { ShareChoices("A good read about native apps", canWrite, {}, {}, {}) }
            }
        }
    }

    @Test fun share_chooser_phone() = chooser(phone = true, canWrite = true)
    @Test fun share_chooser_tablet() = chooser(phone = false, canWrite = true)
    @Test fun share_chooser_viewer() = chooser(phone = true, canWrite = false)
    @Test fun dark_share_chooser_phone() = chooser(phone = true, canWrite = true, mode = ThemeMode.Dark)

    private fun widget(snap: TodaySnapshot) {
        val today = LocalDate.parse(snap.date)
        val root = paparazzi.inflate<LinearLayout>(R.layout.today_widget)
        val rows = listOf(R.id.widget_row1, R.id.widget_row2, R.id.widget_row3, R.id.widget_row4, R.id.widget_row5)
        root.findViewById<TextView>(R.id.widget_count).text = if (snap.signedIn) snap.total.toString() else ""
        root.findViewById<TextView>(R.id.widget_empty).apply {
            text = TodayFeed.emptyText(snap)
            visibility = if (snap.items.isEmpty()) View.VISIBLE else View.GONE
        }
        snap.items.forEachIndexed { i, item ->
            root.findViewById<TextView>(rows[i]).apply {
                text = TodayFeed.rowText(item, snap, today)
                visibility = View.VISIBLE
            }
        }
        root.layoutParams = android.view.ViewGroup.LayoutParams(560, 340)
        paparazzi.snapshot(root)
    }

    private val path = "notivelo://w/w1/tasks/today"

    @Test fun today_widget() = widget(
        TodaySnapshot(
            true, false, "2026-12-01", 4, path,
            listOf(
                TodayItem("a", "Send the invoice", null, true, "$path?task=a"),
                TodayItem("b", "Standup notes", "09:30", false, "$path?task=b"),
                TodayItem("c", "Call Sam about the launch checklist and the store listing", "14:00", false, "$path?task=c"),
                TodayItem("d", "Water the plants", null, false, "$path?task=d"),
            ),
        ),
    )

    @Test fun today_widget_all_clear() = widget(TodaySnapshot(true, false, "2026-12-01", 0, path, emptyList()))
    @Test fun today_widget_locked() = widget(TodaySnapshot(true, true, "2026-12-01", 3, path, emptyList()))
    @Test fun today_widget_signed_out() = widget(TodayFeed.signedOut(LocalDate.of(2026, 12, 1)))
}
