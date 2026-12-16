package com.notivelo.app.system

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.notivelo.app.MainActivity
import com.notivelo.app.R

/**
 * The app icon's badge: due today or overdue. Android has no badge call of its own: launchers draw a dot (or a count,
 * from `setNumber`) for an app with a notification, so a quiet notification in the "Due today" channel (no sound, no
 * status-bar icon) carries the count while it is above zero. Turning the channel off in Settings turns the badge off.
 */
object Badge {
    private const val ID = 1

    @SuppressLint("MissingPermission")
    fun update(context: Context, snap: TodaySnapshot) {
        val nm = NotificationManagerCompat.from(context)
        if (!snap.signedIn || snap.total <= 0 || !Channels.allowed(context)) {
            nm.cancel(ID)
            return
        }
        Channels.ensure(context)
        val open = Intent(Intent.ACTION_VIEW, Uri.parse(snap.path ?: "notivelo://"), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val n = NotificationCompat.Builder(context, Channels.DUE_TODAY)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(0xFF4F46E5.toInt())
            .setContentTitle(text(snap.total))
            .setNumber(snap.total)
            .setBadgeIconType(NotificationCompat.BADGE_ICON_SMALL)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setContentIntent(PendingIntent.getActivity(context, 2, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            .build()
        nm.notify(ID, n)
    }

    fun text(total: Int): String = if (total == 1) "1 task due today" else "$total tasks due today"

    fun clear(context: Context) {
        try { NotificationManagerCompat.from(context).cancel(ID) } catch (e: Exception) { }
    }
}
