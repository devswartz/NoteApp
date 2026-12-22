package com.notivelo.app.ui.tasks

import com.notivelo.app.data.AppState
import com.notivelo.core.Task
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * Today's stats card (the web's `productivity` in taskViews.ts): tasks I completed today, the day streak (consecutive days
 * ending today, or yesterday when nothing is done yet today, with a completion by me) and completions per day for the
 * last 7 days, oldest first. Only sees what the app has loaded (the server sends 30 days of completed tasks).
 */
data class Productivity(val doneToday: Int, val streak: Int, val week: List<Int>) {
    companion object {
        /** The viewer's numbers, from the tasks and full records on this device. */
        fun of(s: AppState, today: LocalDate, zone: ZoneId): Productivity = of(s.tasks, s.user?.id, today, zone) { s.details[it.id]?.completedBy }

        /** [completedBy]: who ticked a task (the full record's `completedBy`); not known: counts for nobody, not for the assignee. */
        fun of(all: List<Task>, me: String?, today: LocalDate, zone: ZoneId, completedBy: (Task) -> String?): Productivity {
            val perDay = HashMap<LocalDate, Int>()
            for (t in all) {
                if (!t.done || me == null || completedBy(t) != me) continue
                val at = t.completedAt ?: continue
                val d = try {
                    Instant.parse(at).atZone(zone).toLocalDate()
                } catch (e: Exception) {
                    continue
                }
                perDay[d] = (perDay[d] ?: 0) + 1
            }
            var streak = 0
            var d = if ((perDay[today] ?: 0) > 0) today else today.minusDays(1)
            while ((perDay[d] ?: 0) > 0) {
                streak++
                d = d.minusDays(1)
            }
            return Productivity(perDay[today] ?: 0, streak, (6 downTo 0).map { perDay[today.minusDays(it.toLong())] ?: 0 })
        }
    }
}
