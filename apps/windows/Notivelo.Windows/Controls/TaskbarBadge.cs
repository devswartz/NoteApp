using Notivelo.Windows.Text;

namespace Notivelo.Windows.Controls;

/// <summary>The taskbar badge: how many of my open tasks are due today or overdue (Apple's AppBadge; the web's dueTodayCount). A numeric badge needs package identity (the MSIX), so an unpackaged run
/// does nothing. The shell sets it with the tray count and clears it when it goes away (sign-out). Platform seam: <see cref="HasIdentity"/> and <see cref="ShowBadge"/>
/// per head (Windows: Platform/Windows/TaskbarBadge.Windows.cs; Linux: no identity, so nothing is shown).</summary>
internal static partial class TaskbarBadge
{
    private static int _last = -1;

    /// <summary>Whether the app runs with package identity (an installed MSIX); unpackaged, the Package API throws.</summary>
    public static bool IsPackaged
    {
        get
        {
            try { return HasIdentity(); }
            catch (Exception) { return false; }
        }
    }

    private static readonly Lazy<bool> Packaged = new(() => IsPackaged);

    public static void Set(int count)
    {
        var value = BadgeRules.Value(count);
        if (value == _last || !Packaged.Value) return;
        _last = value;
        try { ShowBadge(value); }
        catch (Exception) { _last = -1; }
    }

    /// <summary>True with package identity; may throw when there is none.</summary>
    private static partial bool HasIdentity();

    /// <summary>Show <paramref name="value"/> on the app's badge (0 clears it). Throws on failure.</summary>
    private static partial void ShowBadge(int value);
}
