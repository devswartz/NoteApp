using Microsoft.Windows.PushNotifications;

namespace Notivelo.Windows.Data;

/// <summary>Windows: WNS through the Windows App SDK's PushNotificationManager, and the app notification a launch came from.</summary>
internal static partial class PushRegistration
{
    private static partial bool RegisterPlatform()
    {
        if (!PushNotificationManager.IsSupported()) return false;
        PushNotificationManager.Default.Register();
        return true;
    }

    private static async partial Task<string?> CreateChannelAsync(Guid objectId)
    {
        var result = await PushNotificationManager.Default.CreateChannelAsync(objectId);
        if (result.Status != PushNotificationChannelStatus.CompletedSuccess) return null;
        return result.Channel.Uri.ToString();
    }

    private static partial string? LaunchNotificationArgument()
    {
        if (Microsoft.Windows.AppLifecycle.AppInstance.GetCurrent().GetActivatedEventArgs() is { Kind: Microsoft.Windows.AppLifecycle.ExtendedActivationKind.AppNotification } a
            && a.Data is Microsoft.Windows.AppNotifications.AppNotificationActivatedEventArgs n)
            return n.Argument;
        return null;
    }
}
