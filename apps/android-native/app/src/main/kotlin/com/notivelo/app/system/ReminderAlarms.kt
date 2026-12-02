package com.notivelo.app.system

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build

/**
 * The planned reminders handed to AlarmManager (one alarm each, at most [ReminderPlan.MAX_ALARMS]) and kept in the app's
 * preferences so a reboot can hand them over again. Exact when the system allows it (Alarms & reminders), else
 * `setAndAllowWhileIdle`, which Android may hold back a few minutes.
 */
object ReminderAlarms {
    private const val PREFS = "reminders"
    private const val KEY = "plan"
    const val ACTION_FIRE = "com.notivelo.app.REMINDER_FIRE"
    const val ACTION_SNOOZE = "com.notivelo.app.REMINDER_SNOOZE"

    fun plan(context: Context): List<PlannedReminder> =
        ReminderPlan.decode(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null))

    private fun save(context: Context, plan: List<PlannedReminder>) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, ReminderPlan.encode(plan)).apply()
    }

    /** Replace the whole plan: alarms no longer in it are cancelled, the next ones scheduled. Snoozed reminders stay. */
    @Synchronized
    fun replace(context: Context, fresh: List<PlannedReminder>) {
        val now = System.currentTimeMillis()
        val old = plan(context)
        val snoozed = old.filter { it.id.endsWith(ReminderPlan.SNOOZED) && it.atMs > now && fresh.any { f -> f.taskId == it.taskId } }
        val next = ReminderPlan.next(fresh.filter { f -> snoozed.none { s -> ReminderPlan.baseId(s.id) == f.id } } + snoozed, now)
        for (r in old) if (next.none { it.id == r.id }) cancel(context, r.id)
        for (r in next) schedule(context, r)
        save(context, next)
    }

    /** Add one (a snooze), replacing one with the same id. */
    @Synchronized
    fun add(context: Context, r: PlannedReminder) {
        val rest = plan(context).filter { it.id != r.id }
        schedule(context, r)
        save(context, ReminderPlan.next(rest + r, System.currentTimeMillis()))
    }

    /** The reminder fired: out of the plan. */
    @Synchronized
    fun fired(context: Context, id: String): PlannedReminder? {
        val all = plan(context)
        save(context, all.filter { it.id != id })
        return all.firstOrNull { it.id == id }
    }

    /** After a reboot or an update: the alarms are gone, hand the plan over again. */
    @Synchronized
    fun reschedule(context: Context) {
        val next = ReminderPlan.next(plan(context), System.currentTimeMillis())
        for (r in next) schedule(context, r)
        save(context, next)
    }

    /** Sign-out: nothing of this person stays scheduled. */
    @Synchronized
    fun clear(context: Context) {
        for (r in plan(context)) cancel(context, r.id)
        save(context, emptyList())
    }

    private fun fireIntent(context: Context, id: String): Intent =
        Intent(context, ReminderReceiver::class.java).setAction(ACTION_FIRE).setData(Uri.parse("notivelo-reminder://fire/" + Uri.encode(id)))

    private fun schedule(context: Context, r: PlannedReminder) {
        val am = context.getSystemService(AlarmManager::class.java) ?: return
        val pi = PendingIntent.getBroadcast(context, 0, fireIntent(context, r.id), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.atMs, pi)
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.atMs, pi)
            }
        } catch (e: SecurityException) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, r.atMs, pi)
        }
    }

    private fun cancel(context: Context, id: String) {
        val am = context.getSystemService(AlarmManager::class.java) ?: return
        val pi = PendingIntent.getBroadcast(context, 0, fireIntent(context, id), PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE) ?: return
        am.cancel(pi)
        pi.cancel()
    }
}
