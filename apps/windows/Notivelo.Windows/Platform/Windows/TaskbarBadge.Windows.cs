using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Controls;

/// <summary>Windows: package identity and the numeric badge through BadgeUpdateManager.</summary>
internal static partial class TaskbarBadge
{
    private static partial bool HasIdentity()
    {
        _ = global::Windows.ApplicationModel.Package.Current.Id;
        return true;
    }

    private static partial void ShowBadge(int value)
    {
        var updater = global::Windows.UI.Notifications.BadgeUpdateManager.CreateBadgeUpdaterForApplication();
        if (value == 0) { updater.Clear(); return; }
        var doc = new global::Windows.Data.Xml.Dom.XmlDocument();
        doc.LoadXml(AuditRules.BadgeXml(value));
        updater.Update(new global::Windows.UI.Notifications.BadgeNotification(doc));
    }
}
