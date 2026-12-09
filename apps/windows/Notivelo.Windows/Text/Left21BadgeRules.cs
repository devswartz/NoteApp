namespace Notivelo.Windows.Text;

/// <summary>left21: the taskbar badge's number (PARITY 182). The count is the tray's: my open tasks due today or overdue. The other platforms put the plain count on the icon; the
/// badge template shows anything above 99 as "99+" by itself, so only a silly size is cut.</summary>
public static class BadgeRules
{
    public const int Max = 999;

    /// <summary>What to show: 0 means clear the badge (nothing due, or signed out), else the count up to <see cref="Max"/>.</summary>
    public static int Value(int count) => count <= 0 ? 0 : Math.Min(count, Max);
}
