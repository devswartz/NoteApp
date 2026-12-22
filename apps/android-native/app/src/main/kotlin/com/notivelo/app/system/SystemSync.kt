package com.notivelo.app.system

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.app.data.SessionStore
import com.notivelo.core.Task
import com.notivelo.core.TaskDetail
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * What the app keeps up to date outside its window while it runs, from the task list: the Today widget's snapshot,
 * the app icon's badge and the local reminders (AlarmManager). Started by MainActivity (not for look scenes or the offline test source). Sign-out clears it all.
 */
class SystemSync(
    private val activity: FragmentActivity,
    private val model: AppViewModel,
    private val backend: Backend,
    private val store: SessionStore,
) {
    private val context: Context = activity.applicationContext
    private val prefs = context.getSharedPreferences("system", Context.MODE_PRIVATE)
    private val ask = if (Build.VERSION.SDK_INT >= 33) activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { } else null

    /** The snapshot last handed to the widget (and the badge): only a change is published. */
    private var published: TodaySnapshot? = null

    private data class Key(val phase: Phase, val userId: String?, val workspaceId: String?, val tasks: List<Task>, val details: Map<String, TaskDetail>) {
        fun createdBy(t: Task): String? = details[t.id]?.createdBy
    }

    fun start() {
        Channels.ensure(context)
        activity.lifecycleScope.launch {
            model.state.map { Key(it.phase, it.user?.id, it.workspaceId, it.tasks, it.details) }.distinctUntilChanged().collectLatest { onChange(it) }
        }
    }

    private suspend fun onChange(k: Key) {
        if (k.phase == Phase.SignedOut && store.refreshToken == null) {
            signedOut()
            return
        }
        val me = k.userId ?: return
        val ws = k.workspaceId ?: return
        if (k.phase != Phase.SignedIn) return
        val appLock = try { com.notivelo.app.ui.palette.ShellPrefs(context).appLock } catch (e: Throwable) { false }
        val snap = TodayFeed.build(k.tasks, me, ws, appLock, java.time.LocalDate.now(), k::createdBy)
        publish(snap)
        if (snap.total > 0) askOnce()
        // A burst of changes (ticks, a sync, a workspace switch) plans once; a newer list cancels this one.
        delay(3_000)
        planReminders(k, me, ws)
    }

    private suspend fun planReminders(k: Key, me: String, ws: String) {
        // While a workspace is still loading (or nothing is stored offline) the list is empty: keep what is planned.
        if (k.tasks.isEmpty()) return
        val read = ReminderPlan.tasksToRead(k.tasks, me, createdBy = k::createdBy)
        val found = withContext(Dispatchers.IO) {
            val list = mutableListOf<PlannedReminder>()
            for (t in read) {
                val rs = try {
                    backend.taskReminders(t.id)
                } catch (e: BackendError.Offline) {
                    return@withContext null
                } catch (e: BackendError.SignedOut) {
                    return@withContext null
                } catch (e: Exception) {
                    continue
                }
                for (r in rs) {
                    val at = ReminderPlan.parseInstant(r.nextFireAt) ?: continue
                    list += PlannedReminder(r.id, t.id, ws, t.title, t.dueDate, t.dueTime, t.locked, at)
                }
            }
            list
        }
        if (found == null) {
            // Offline: keep the plan, without reminders of tasks that were done meanwhile.
            ReminderAlarms.replace(context, ReminderPlan.keepOpen(ReminderAlarms.plan(context), k.tasks))
            return
        }
        ReminderAlarms.replace(context, found + ReminderPlan.keepUnsure(ReminderAlarms.plan(context), k.tasks) { it.id in k.details })
        if (found.isNotEmpty()) askOnce()
    }

    /** Android 13+: ask once for notifications, the first time there is something to show. */
    private fun askOnce() {
        val launcher = ask ?: return
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        if (prefs.getBoolean("askedNotifications", false)) return
        if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        prefs.edit().putBoolean("askedNotifications", true).apply()
        try { launcher.launch(Manifest.permission.POST_NOTIFICATIONS) } catch (e: Exception) { }
    }

    private fun publish(snap: TodaySnapshot) {
        if (snap == published) return
        published = snap
        try { TodayWidget.update(context, snap) } catch (e: Exception) { }
        try { Badge.update(context, snap) } catch (e: Exception) { }
    }

    private fun signedOut() {
        publish(TodayFeed.signedOut(java.time.LocalDate.now()))
        ReminderAlarms.clear(context)
        try { NotificationManagerCompat.from(context).cancelAll() } catch (e: Exception) { }
    }
}
