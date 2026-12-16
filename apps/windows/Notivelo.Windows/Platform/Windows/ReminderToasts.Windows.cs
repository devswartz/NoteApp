using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Toast = global::Windows.UI.Notifications;

namespace Notivelo.Windows.Controls;

/// <summary>Windows: scheduled toasts through ToastNotificationManager, taps through the Windows App SDK's AppNotificationManager.</summary>
internal static partial class ReminderToasts
{
    private const string Group = "reminders";

    private static partial void RegisterPlatformActivation(Action<string, IDictionary<string, string>> invoked)
    {
        var mgr = Microsoft.Windows.AppNotifications.AppNotificationManager.Default;
        mgr.NotificationInvoked += (_, e) => invoked(e.Argument, e.UserInput);
        mgr.Register();
    }

    private static partial void ScheduleToasts(IReadOnlyList<ReminderEntry> planned)
    {
        var notifier = Toast.ToastNotificationManager.CreateToastNotifier();
        foreach (var old in notifier.GetScheduledToastNotifications().Where(n => n.Group == Group).ToList()) notifier.RemoveFromSchedule(old);
        foreach (var e in planned)
        {
            var doc = new global::Windows.Data.Xml.Dom.XmlDocument();
            doc.LoadXml(ReminderRules.ToastXml(e));
            notifier.AddToSchedule(new Toast.ScheduledToastNotification(doc, new DateTimeOffset(e.FireAtUtc, TimeSpan.Zero)) { Tag = Tag(e), Group = Group });
        }
    }

    private static string Tag(ReminderEntry e) => e.ReminderId.Length <= 64 ? e.ReminderId : e.ReminderId[..64];

    private static partial void UnscheduleToasts()
    {
        var n = Toast.ToastNotificationManager.CreateToastNotifier();
        foreach (var old in n.GetScheduledToastNotifications().Where(x => x.Group == Group).ToList()) n.RemoveFromSchedule(old);
    }
}
