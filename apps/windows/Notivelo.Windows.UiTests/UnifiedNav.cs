using FlaUI.Core.AutomationElements;

namespace Notivelo.Windows.UiTests;

/// <summary>Unified workspaces: no workspace button on the rail. Workspace settings are reached from the account menu: Workspaces, then a workspace's chevron,
/// then a tab (people, teams, tags, notebooks, general) or its header's Activity / Trash buttons.</summary>
internal static class UnifiedNav
{
    private static AutomationElement Find(AppHost h, string id, int ms = 20000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    public static void Press(AppHost h, string id)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { var e = Find(h, id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else { e.Click(); Thread.Sleep(250); } return; }
            catch (Exception) when (sw.ElapsedMilliseconds < 15000) { Thread.Sleep(200); }
        }
    }

    /// <summary>Settings › Workspaces (the list).</summary>
    public static void WorkspacesList(AppHost h)
    {
        Press(h, "rail-account");
        Find(h, "menu-account");
        Press(h, "menu-workspaces");
        Find(h, "workspaces-list");
    }

    /// <summary>A workspace's page on a tab (the sample's only workspace is "Workspace").</summary>
    public static void WorkspaceTab(AppHost h, string tab, string workspaceSlug = "workspace")
    {
        WorkspacesList(h);
        Press(h, "ws-open-" + workspaceSlug);
        Press(h, "ws-tab-" + tab);
    }

    public static void Activity(AppHost h) { WorkspaceTab(h, "people"); Press(h, "ws-activity-btn"); }
    public static void Trash(AppHost h) { WorkspaceTab(h, "people"); Press(h, "ws-trash-btn"); }
    public static void JoinInvite(AppHost h) { Press(h, "rail-account"); Find(h, "menu-account"); Press(h, "menu-join-invite"); }
}
