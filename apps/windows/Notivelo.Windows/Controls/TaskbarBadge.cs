using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Controls;

/// <summary>The taskbar badge: how many of my open tasks are due today or overdue (Apple's AppBadge; the web's dueTodayCount). A numeric badge needs package identity (the MSIX), so an unpackaged run
/// does nothing. The shell sets it with the tray count and clears it when it goes away (sign-out).</summary>
internal static class TaskbarBadge
{
    private static int _last = -1;

    /// <summary>Whether the app runs with package identity (an installed MSIX); unpackaged, the Package API throws.</summary>
    public static bool IsPackaged
    {
        get
        {
            try { _ = global::Windows.ApplicationModel.Package.Current.Id; return true; }
            catch (Exception) { return false; }
        }
    }

    private static readonly Lazy<bool> Packaged = new(() => IsPackaged);

    public static void Set(int count)
    {
        var value = BadgeRules.Value(count);
        if (value == _last || !Packaged.Value) return;
        _last = value;
        try
        {
            var updater = global::Windows.UI.Notifications.BadgeUpdateManager.CreateBadgeUpdaterForApplication();
            if (value == 0) { updater.Clear(); return; }
            var doc = new global::Windows.Data.Xml.Dom.XmlDocument();
            doc.LoadXml(AuditRules.BadgeXml(value));
            updater.Update(new global::Windows.UI.Notifications.BadgeNotification(doc));
        }
        catch (Exception) { _last = -1; }
    }
}
