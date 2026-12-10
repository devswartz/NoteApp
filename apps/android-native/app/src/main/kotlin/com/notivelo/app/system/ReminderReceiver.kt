package com.notivelo.app.system

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.notivelo.app.MainActivity
import com.notivelo.app.R
import com.notivelo.app.ui.palette.ShellPrefs
import java.time.LocalDate
import java.time.ZoneId

/**
 * A planned reminder fires (a notification with Snooze 10 min / 1 hour / Tomorrow and a tap that opens the task), a
 * Snooze is chosen (the reminder comes back at that time, on this device: a local reminder has no server snooze token),
 * or the device restarted (the plan is handed to AlarmManager again).
 */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ReminderAlarms.ACTION_FIRE -> {
                val id = intent.data?.lastPathSegment ?: return
                val r = ReminderAlarms.fired(context, id) ?: return
                show(context, r)
            }
            ReminderAlarms.ACTION_SNOOZE -> {
                val r = fromExtras(intent) ?: return
                val option = intent.getStringExtra(EXTRA_OPTION) ?: return
                NotificationManagerCompat.from(context).cancel(ReminderPlan.number(r.id))
                val at = ReminderPlan.snoozeAt(option, System.currentTimeMillis(), ZoneId.systemDefault()) ?: return
                ReminderAlarms.add(context, ReminderPlan.snoozed(r, at))
            }
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> ReminderAlarms.reschedule(context)
        }
    }

    companion object {
        private const val EXTRA_OPTION = "option"

        @SuppressLint("MissingPermission")
        fun show(context: Context, r: PlannedReminder) {
            Channels.ensure(context)
            if (!Channels.allowed(context)) return
            val appLock = try { ShellPrefs(context).appLock } catch (e: Throwable) { false }
            val number = ReminderPlan.number(r.id)
            val open = Intent(Intent.ACTION_VIEW, Uri.parse(ReminderPlan.taskLink(r.workspaceId, r.taskId)), context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            val b = NotificationCompat.Builder(context, Channels.REMINDERS)
                .setSmallIcon(R.drawable.ic_stat_notify)
                .setColor(0xFF4F46E5.toInt())
                .setContentTitle(ReminderPlan.shownTitle(r, appLock))
                .setContentText(ReminderPlan.body(r, LocalDate.now()))
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(context, number, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            for ((label, option) in ReminderPlan.snoozeOptions) {
                b.addAction(0, label, snoozeIntent(context, r, option))
            }
            NotificationManagerCompat.from(context).notify(number, b.build())
        }

        private fun snoozeIntent(context: Context, r: PlannedReminder, option: String): PendingIntent {
            val i = Intent(context, ReminderReceiver::class.java)
                .setAction(ReminderAlarms.ACTION_SNOOZE)
                .setData(Uri.parse("notivelo-reminder://snooze/" + Uri.encode(ReminderPlan.baseId(r.id)) + "/" + option))
                .putExtra(EXTRA_OPTION, option)
                .putExtra("id", r.id).putExtra("task", r.taskId).putExtra("ws", r.workspaceId).putExtra("title", r.title)
                .putExtra("dueDate", r.dueDate).putExtra("dueTime", r.dueTime).putExtra("locked", r.locked)
            return PendingIntent.getBroadcast(context, 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }

        private fun fromExtras(i: Intent): PlannedReminder? {
            val id = i.getStringExtra("id") ?: return null
            return PlannedReminder(
                id = id,
                taskId = i.getStringExtra("task") ?: return null,
                workspaceId = i.getStringExtra("ws") ?: return null,
                title = i.getStringExtra("title").orEmpty(),
                dueDate = i.getStringExtra("dueDate"),
                dueTime = i.getStringExtra("dueTime"),
                locked = i.getBooleanExtra("locked", false),
                atMs = 0L,
            )
        }
    }
}
