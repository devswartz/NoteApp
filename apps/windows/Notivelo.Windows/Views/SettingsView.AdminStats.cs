using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Settings > App > Admin stats (the core's is_server_admin and server_admin_stats; the server's /admin/me and /admin/stats): the server's health and usage numbers in four cards,
// Server, Content, Live and Requests, read again with Refresh. The entry shows only when the server says the signed-in person runs it (asked each time Settings opens; an
// error hides it). The web has no such screen: it follows the look of the other Settings sections.
internal sealed partial class SettingsView
{
    private bool _serverAdmin;
    private int _adminCheck;

    /// <summary>Ask the server whether the signed-in person runs it and show or hide "Admin stats" to match (Settings opening calls this).</summary>
    internal async void CheckServerAdmin()
    {
        var ticket = ++_adminCheck;
        bool on;
        try { on = await _source.IsServerAdmin(); }
        catch (Exception) { on = false; }
        if (ticket != _adminCheck || on == _serverAdmin) return;
        _serverAdmin = on;
        if (!on && _section == "admin-stats") _section = "profile";
        Rebuild();
    }

    private FrameworkElement AdminStatsPage()
    {
        var p = Page("Admin stats", "How this server is doing: its health, what it holds and the requests it has answered. Only server admins see this.");
        var bar = new Grid { ColumnSpacing = 16, Margin = new Thickness(0, 0, 0, 16) };
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var status = Sentence("Loading…", "admin-stats-status");
        status.VerticalAlignment = VerticalAlignment.Center;
        bar.Children.Add(status);
        var refresh = Act("Refresh", "admin-stats-refresh");
        refresh.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(refresh, 1);
        bar.Children.Add(refresh);
        var cards = new StackPanel { Spacing = 16 };
        AutomationProperties.SetAutomationId(cards, "admin-stats-cards");
        AutomationProperties.SetName(cards, "Admin stats");
        p.Children.Add(bar);
        p.Children.Add(cards);
        refresh.Click += async (_, _) => await Load();
        _ = Load();
        return p;

        async Task Load()
        {
            refresh.IsEnabled = false;
            Say(status, "Loading…", B("TextMuted"));
            PageToolResult<Notivelo.Native.AdminStats> r;
            try { r = await _source.LoadServerStats(); }
            catch (Exception e) { r = PageToolResult<Notivelo.Native.AdminStats>.Fail(ErrorText.Message(e)); }
            refresh.IsEnabled = true;
            if (!r.Ok || r.Value is null) { Say(status, r.Error ?? "Could not load the stats.", B("Danger")); return; }
            var s = r.Value;
            cards.Children.Clear();
            cards.Children.Add(StatGroup("Server", "admin-stats-server", new[]
            {
                ("Version", s.Version, "version"),
                ("Uptime", AdminStatsRules.Uptime(s.UptimeSeconds), "uptime"),
                ("Memory", AdminStatsRules.Memory(s.MemoryRssMb, s.MemoryHeapUsedMb), "memory"),
                ("Database size", AdminStatsRules.Mb(s.DbBytes), "db"),
            }));
            cards.Children.Add(StatGroup("Content", "admin-stats-content", new[]
            {
                ("Users", AdminStatsRules.Count(s.Users), "users"),
                ("Workspaces", AdminStatsRules.Count(s.Workspaces), "workspaces"),
                ("Notebooks", AdminStatsRules.Count(s.Notebooks), "notebooks"),
                ("Pages", AdminStatsRules.Count(s.Pages), "pages"),
                ("Open tasks", AdminStatsRules.Count(s.TasksOpen), "tasks-open"),
                ("Done tasks", AdminStatsRules.Count(s.TasksDone), "tasks-done"),
                ("Signed-in devices", AdminStatsRules.Count(s.ActiveSessions), "sessions"),
            }));
            cards.Children.Add(StatGroup("Live", "admin-stats-live", new[]
            {
                ("Open pages", AdminStatsRules.Count(s.CollabOpenPages), "open-pages"),
                ("Connections", AdminStatsRules.Count(s.CollabConnections), "connections"),
                ("Event users / sockets", AdminStatsRules.Pair(s.EventUsers, s.EventSockets), "events"),
                ("Sync updates", AdminStatsRules.Updates(s.SyncUpdates, s.SyncUpdateBytes), "updates"),
                ("Saves", AdminStatsRules.Count(s.SyncSaves), "saves"),
                ("Slowest apply", AdminStatsRules.Ms(s.SyncApplyMsMax), "apply-max"),
                ("Slowest save", AdminStatsRules.Ms(s.SyncSaveMsMax), "save-max"),
                ("Largest live page", AdminStatsRules.Mb(s.SyncDocBytesMax), "doc-max"),
            }));
            var requests = new List<(string, string, string)>
            {
                ("Counting since", AdminStatsRules.Since(s.RequestsSince), "since"),
                ("Requests", AdminStatsRules.Count(s.RequestsTotal), "total"),
                ("Health checks", AdminStatsRules.Count(s.HealthChecks), "health"),
            };
            foreach (var c in s.RequestsByStatus) requests.Add((AdminStatsRules.StatusLabel(c.Status), AdminStatsRules.Count(c.Count), "status-" + c.Status));
            requests.Add((AdminStatsRules.LatencyLabel(s.LatencySamples), AdminStatsRules.Latency(s.LatencyP50Ms, s.LatencyP95Ms, s.LatencyP99Ms), "latency"));
            cards.Children.Add(StatGroup("Requests", "admin-stats-requests", requests));
            Say(status, "", B("TextMuted"));
        }
    }

    /// <summary>One card of numbers: a heading, then label and value rows.</summary>
    private Border StatGroup(string title, string id, IEnumerable<(string Label, string Value, string Key)> rows)
    {
        var sp = new StackPanel { Spacing = 12 };
        sp.Children.Add(Ui.Text(title, 15, B("Text"), 700, lineHeight: 22));
        foreach (var (label, value, key) in rows) sp.Children.Add(StatRow(label, value, id + "-" + key));
        var card = Card(sp);
        AutomationProperties.SetAutomationId(card, id);
        AutomationProperties.SetName(card, title);
        return card;
    }

    private UIElement StatRow(string label, string value, string id)
    {
        var g = new Grid { ColumnSpacing = 12 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(220) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.Children.Add(Ui.Text(label, 13.5, B("TextMuted")));
        var v = Ui.Text(value, 13.5, B("Text"), 500);
        Grid.SetColumn(v, 1);
        g.Children.Add(v);
        AutomationProperties.SetAutomationId(g, id);
        AutomationProperties.SetName(g, label + ": " + value);
        return g;
    }
}
