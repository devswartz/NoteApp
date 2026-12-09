package com.notivelo.app.ui.settings

import android.app.TimePickerDialog
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable
import com.notivelo.core.NotificationSettingsChange
import java.time.ZoneId

private fun change(
    timeZone: String? = null,
    emailEnabled: Boolean? = null,
    defaultReminderTime: String? = null,
    digestEnabled: Boolean? = null,
    digestTime: String? = null,
) = NotificationSettingsChange(timeZone, emailEnabled, defaultReminderTime, digestEnabled, digestTime)

/** Notifications (`NotificationSettingsPanel.tsx`): email reminders, default reminder time, time zone, daily digest, quiet hours per workspace, the calendar feed and a test. */
@Composable
internal fun NotificationsSection(state: AppState, actions: ShellActions) {
    val n = state.account.notifications
    val p = pal()
    LaunchedEffect(Unit) { actions.account.loadNotifications() }
    val s = n.settings
    if (s == null) {
        SettingsCard {
            WText(if (n.failed) "Could not load the notification settings." else "Loading notification settings…", 14f * bodyScale(), p.textMuted)
            if (n.failed) {
                Box(Modifier.padding(top = 12.dp))
                SettingsButton("Try again", actions.account::loadNotifications)
            }
        }
        return
    }
    SettingsCard(title = "Notifications") {
        SettingRow("Email reminders", "Reminders and the daily digest by email") {
            SwitchToggle(s.emailEnabled, { actions.account.saveNotificationSettings(change(emailEnabled = it)) })
        }
        RowGap()
        SettingRow("Default reminder time", "For tasks with a date but no time") {
            TimeButton(s.defaultReminderTime) { actions.account.saveNotificationSettings(change(defaultReminderTime = it)) }
        }
        RowGap()
        SettingRow("Time zone", "Due dates and reminders use this zone") {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val device = ZoneId.systemDefault().id
                if (s.timeZone != device) SettingsButton("Use $device", { actions.account.saveNotificationSettings(change(timeZone = device)) })
                SettingsButton(s.timeZone, { actions.account.pickTimeZone(true) }, icon = Ic.globe)
            }
        }
        RowGap()
        SettingRow("Daily digest", "An email with today’s and overdue tasks") {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (s.digestEnabled) TimeButton(s.digestTime) { actions.account.saveNotificationSettings(change(digestTime = it)) }
                SwitchToggle(s.digestEnabled, { actions.account.saveNotificationSettings(change(digestEnabled = it)) }, enabled = s.emailEnabled)
            }
        }
    }
    CatchUpSettingsCard(state, actions)
    SettingsCard(title = "Quiet hours") {
        for ((i, w) in state.workspaces.withIndex()) {
            if (i > 0) RowGap()
            val q = n.quiet.firstOrNull { it.workspaceId == w.id }
            SettingRow(
                "Quiet hours" + if (state.workspaces.size > 1) " · ${w.name}" else "",
                "Reminders for this workspace wait until quiet hours end",
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (q != null) {
                        TimeButton(q.start) { actions.account.setQuietHours(w.id, it, q.end) }
                        WText("–", 14f, p.textMuted)
                        TimeButton(q.end) { actions.account.setQuietHours(w.id, q.start, it) }
                    }
                    SwitchToggle(q != null, {
                        if (it) actions.account.setQuietHours(w.id, NotificationRules.QUIET_START, NotificationRules.QUIET_END) else actions.account.clearQuietHours(w.id)
                    })
                }
            }
        }
    }
    CalendarFeedCard(state, actions)
    SettingsButton("Send a test notification", actions.account::sendTestNotification, icon = Ic.send, modifier = Modifier.padding(bottom = 16.dp))
    if (n.pickingTimeZone) TimeZoneDialog(s.timeZone, actions)
}

@Composable
private fun CalendarFeedCard(state: AppState, actions: ShellActions) {
    val n = state.account.notifications
    val feed = n.feedEnabled ?: return
    val p = pal()
    val k = bodyScale()
    val clipboard = LocalClipboardManager.current
    SettingsCard(title = "Calendar feed") {
        WText(
            when {
                n.feedUrl != null -> "Copy this private link into Apple or Google Calendar (“subscribe by URL”). It is shown only now; anyone with it can see your dated tasks."
                feed -> "On. Reset the link to see it again (the old one stops working)."
                else -> "Subscribe to your tasks with due dates from any calendar app"
            },
            13f * k, p.textMuted, lineHeight = 1.45f, maxLines = 6,
        )
        if (n.feedUrl != null) {
            Box(Modifier.padding(top = 12.dp))
            val shape = RoundedCornerShape(8.dp)
            Row(
                Modifier.fillMaxWidth().height(if (LocalPhone.current) 40.dp else 34.dp).background(p.bg, shape).border(1.dp, p.border, shape).padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                WText(n.feedUrl, 13f, p.text, Modifier.weight(1f))
            }
            Box(Modifier.padding(top = 10.dp))
            SettingsButton("Copy link", {
                clipboard.setText(AnnotatedString(n.feedUrl))
                actions.account.dismissCalendarFeedUrl()
            }, icon = Ic.copy)
        }
        CardFooter {
            if (feed) SettingsButton("Turn off", actions.account::disableCalendarFeed)
            if (feed) Box(Modifier.padding(start = 8.dp))
            SettingsButton(if (feed) "Reset link" else "Create link", actions.account::resetCalendarFeed)
        }
    }
}

/** A time (HH:mm) as a 34 dp field (40 on a phone) that opens the system time picker. */
@Composable
internal fun TimeButton(value: String, onPick: (String) -> Unit) {
    val p = pal()
    val context = LocalContext.current
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier
            .height(if (LocalPhone.current) 40.dp else 34.dp)
            .background(p.bg, shape).border(1.dp, p.border, shape)
            .tappable {
                val (h, m) = NotificationRules.parse(value)
                TimePickerDialog(context, { _, hour, minute -> onPick(NotificationRules.time(hour, minute)) }, h, m, true).show()
            }
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        WText(value, 14f * bodyScale(), p.text, lineHeight = 1f)
        LIcon(Ic.clock, 14.dp, p.textMuted)
    }
}

@Composable
private fun TimeZoneDialog(current: String, actions: ShellActions) {
    val p = pal()
    val zones = remember(current) {
        NotificationRules.zones(ZoneId.getAvailableZoneIds(), current, ZoneId.systemDefault().id)
    }
    SettingsDialog(
        title = "Time zone",
        description = "Due dates and reminders use this zone",
        onClose = { actions.account.pickTimeZone(false) },
        footer = { SettingsButton("Cancel", { actions.account.pickTimeZone(false) }) },
    ) {
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 320.dp)) {
            items(zones) { z ->
                Row(
                    Modifier.fillMaxWidth().height(40.dp).tappable {
                        actions.account.pickTimeZone(false)
                        if (z != current) actions.account.saveNotificationSettings(change(timeZone = z))
                    },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    WText(z, 14f, if (z == current) p.accent else p.text, Modifier.weight(1f), weight = if (z == current) 600 else 400)
                    if (z == current) LIcon(Ic.check, 15.dp, p.accent)
                }
            }
        }
    }
}
