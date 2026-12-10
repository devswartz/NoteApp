package com.notivelo.app.system

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat

/** The app's notification channels and the one permission check every post goes through. */
object Channels {
    const val REMINDERS = "reminders"
    const val DUE_TODAY = "due-today"

    fun ensure(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(
            NotificationChannel(REMINDERS, "Task reminders", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Reminders you set on tasks, with Snooze."
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(DUE_TODAY, "Due today", NotificationManager.IMPORTANCE_MIN).apply {
                description = "A quiet count of your tasks due today or overdue: the app icon's badge."
                setShowBadge(true)
                setSound(null, null)
                enableVibration(false)
            },
        )
    }

    /** Whether the app may post (Android 13 asks; earlier versions only have the user's switch). */
    fun allowed(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        return androidx.core.app.NotificationManagerCompat.from(context).areNotificationsEnabled()
    }
}
