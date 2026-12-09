package com.notivelo.app.system

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import com.notivelo.app.MainActivity
import com.notivelo.app.R
import java.time.LocalDate

/**
 * The "Today" home-screen widget (as today's app's TodayWidgetProvider): my open tasks due today or overdue, from the
 * snapshot the app writes ([SystemSync] via [update]). Tapping it opens Today; tapping a row opens that task.
 */
class TodayWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val snap = TodayFeed.decode(prefs(context).getString(KEY, null))
        for (id in ids) manager.updateAppWidget(id, render(context, snap))
    }

    companion object {
        private const val PREFS = "today_widget"
        private const val KEY = "snapshot"
        private val ROWS = intArrayOf(R.id.widget_row1, R.id.widget_row2, R.id.widget_row3, R.id.widget_row4, R.id.widget_row5)

        private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        /** Store a new snapshot and redraw every placed widget. */
        fun update(context: Context, snap: TodaySnapshot) {
            prefs(context).edit().putString(KEY, TodayFeed.encode(snap)).apply()
            val manager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, TodayWidget::class.java))
            for (id in ids) manager.updateAppWidget(id, render(context, snap))
        }

        private fun open(context: Context, link: String?, requestCode: Int): PendingIntent {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link ?: "notivelo://"), context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            return PendingIntent.getActivity(context, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }

        private fun render(context: Context, snap: TodaySnapshot?): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.today_widget)
            val today = LocalDate.now()
            val s = snap ?: TodayFeed.signedOut(today)
            for (row in ROWS) views.setViewVisibility(row, View.GONE)
            views.setTextViewText(R.id.widget_count, if (s.signedIn) s.total.toString() else "")
            views.setTextViewText(R.id.widget_empty, TodayFeed.emptyText(s))
            views.setViewVisibility(R.id.widget_empty, if (s.items.isEmpty()) View.VISIBLE else View.GONE)
            s.items.take(ROWS.size).forEachIndexed { i, item ->
                views.setTextViewText(ROWS[i], TodayFeed.rowText(item, s, today))
                views.setViewVisibility(ROWS[i], View.VISIBLE)
                views.setOnClickPendingIntent(ROWS[i], open(context, item.path, 100 + i))
            }
            views.setOnClickPendingIntent(R.id.widget_root, open(context, s.path, 1))
            return views
        }
    }
}
