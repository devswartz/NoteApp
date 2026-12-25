using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Settings › Workspaces (unified workspaces; docs/design/unified-workspaces-old-button-map.md, screens settings-workspaces.png and settings-workspace-detail.png):
// the list of every workspace you're in (New workspace, Import from export, a Default radio, a ⋯ menu, a chevron into it) and, per workspace, everything the old
// workspace button reached: People, Teams, Tags, Notebooks (owners/admins), General, plus Activity and Trash in its header. The panels act on the workspace
// opened here (INotesSource.FocusWorkspace), never on a "current" one.
internal sealed partial class SettingsView
{
    /// <summary>Building a tab of a workspace's page: the tab's own big title is left out (the workspace header is above it).</summary>
    private bool _inDetail;

    private WorkspaceInfo? FocusedInfo => _source.Workspaces.FirstOrDefault(w => w.Id == _source.FocusedWorkspaceId);
    private Workspace FocusedWs() => FocusedInfo is { } w ? _source.Workspace with { Name = w.Name, Initial = w.Name.Length > 0 ? w.Name[..1].ToUpperInvariant() : "W" } : _source.Workspace;

    /// <summary>Open a workspace's page on a tab.</summary>
    private void OpenWorkspace(string id, string tab = "ws-people")
    {
        _source.FocusWorkspace(id);
        Show(tab);
    }

    private static Border Tile(Brush bg, Brush fg, string name, double size) => new()
    {
        Width = size, Height = size, CornerRadius = new CornerRadius(size / 4.5), Background = bg,
        Child = Ui.Text(name.Length > 0 ? name[..1].ToUpperInvariant() : "W", size * 0.45, fg, 700).With(t => { t.HorizontalAlignment = HorizontalAlignment.Center; t.VerticalAlignment = VerticalAlignment.Center; }),
    };

    /// <summary>The looks were asked for since the Workspaces list was last opened from elsewhere.</summary>
    private bool _looksAsked;

    private async Task AskLooks()
    {
        string Shown() => string.Join("|", _source.Workspaces.Select(w => w.Id + "=" + (_source.WorkspaceLooks.TryGetValue(w.Id, out var l) ? l.Icon + "," + l.Color : "")));
        var before = Shown();
        await _source.RefreshWorkspaceLooks();
        if (_section == "workspaces" && Shown() != before) Rebuild();
    }

    private async void MoveWorkspace(string id, int delta)
    {
        var err = await _source.MoveWorkspace(id, delta);
        if (err is not null) Toast(err);
        Rebuild();
    }

    private FrameworkElement WorkspacesList()
    {
        var p = Page("Workspaces", "Every workspace you’re in: people, Teams, tags, notebooks, and which one is your default.");
        var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Margin = new Thickness(0, 0, 0, 16) };
        var add = Act("New workspace", "ws-new", primary: true);
        add.Click += (_, _) => NewWorkspace();
        actions.Children.Add(add);
        p.Children.Add(actions);

        var groups = _source.NotebookGroups;
        var order = groups.Select(x => x.Id).ToList();
        if (!_looksAsked) { _looksAsked = true; _ = AskLooks(); }   // the icons, colours and the account's order again, once per visit
        var list = new StackPanel();
        AutomationProperties.SetAutomationId(list, "workspaces-list");
        AutomationProperties.SetName(list, "Workspaces");
        AutomationProperties.SetItemStatus(list, "workspaces=" + groups.Count + ";default=" + (_source.DefaultWorkspaceId ?? "") + ";order=" + string.Join(",", groups.Select(x => Slug(x.Name))));
        var first = true;
        foreach (var g in groups)
        {
            var wsId = g.Id;
            if (!first) list.Children.Add(new Border { Height = 1, Background = B("Border") });
            first = false;
            var row = new Grid { ColumnSpacing = 12, Padding = new Thickness(16, 12, 12, 12) };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.Children.Add(WorkspaceIcons.Tile(_source, wsId, 30, B));
            var col = new StackPanel { Spacing = 1, VerticalAlignment = VerticalAlignment.Center };
            col.Children.Add(Ui.Text(g.Name, 14, B("Text"), 600));
            col.Children.Add(Ui.Text(UnifiedRules.WorkspaceLine(g.Role, g.Notebooks.Count), 12.5, B("TextMuted")));
            Grid.SetColumn(col, 1); row.Children.Add(col);

            var isDefault = g.IsDefault;
            var radio = new RadioButton { Content = Ui.Text("Default", 13, B("Text2")), IsChecked = isDefault, GroupName = "default-ws", MinWidth = 0, VerticalAlignment = VerticalAlignment.Center };
            AutomationProperties.SetAutomationId(radio, "ws-default-" + Slug(g.Name));
            AutomationProperties.SetName(radio, "Default: " + g.Name);
            radio.Checked += async (_, _) =>
            {
                if (isDefault) return;
                var err = await _source.SetDefaultWorkspace(wsId);
                if (err is not null) { Toast(err); Rebuild(); } else Toast(g.Name + " is now your default workspace");
            };
            Grid.SetColumn(radio, 2); row.Children.Add(radio);

            var more = Ui.IconButton("ellipsis", 15, 28, 28, "More");
            AutomationProperties.SetAutomationId(more, "ws-more-" + Slug(g.Name));
            more.VerticalAlignment = VerticalAlignment.Center;
            more.Click += (_, _) =>
            {
                if (Host is null) return;
                var items = new List<MenuEntry>
                {
                    new("People", "users", () => OpenWorkspace(wsId, "ws-people")),
                    new("General", "settings", () => OpenWorkspace(wsId, "ws-general")),
                    new("Activity", "activity", () => OpenWorkspace(wsId, "ws-activity")),
                    new("Trash", "trash", () => { _source.FocusWorkspace(wsId); Host?.OpenTrash(); }),
                };
                // your own order of the workspaces (the web's row menu): only with more than one, and never past an end
                var up = WorkspaceLookRules.CanMoveUp(order, wsId);
                var down = WorkspaceLookRules.CanMoveDown(order, wsId);
                if (up || down) items.Add(MenuEntry.Sep());
                if (up) items.Add(new(L10n.WorkspacesMoveUp, "arrow-up", () => MoveWorkspace(wsId, -1), Id: "ws-move-up"));
                if (down) items.Add(new(L10n.WorkspacesMoveDown, "arrow-down", () => MoveWorkspace(wsId, 1), Id: "ws-move-down"));
                items.AddRange(new MenuEntry[]
                {
                    MenuEntry.Sep(),
                    new("Leave workspace", "log-out", () => OpenWorkspace(wsId, "ws-general"), Danger: true),
                });
                PopupMenu.Show(_h(), items, more, endAlign: true, id: "menu-ws-more");
            };
            Grid.SetColumn(more, 3); row.Children.Add(more);

            var open = Ui.IconButton("chevron-right", 15, 28, 28, "Open " + g.Name);
            AutomationProperties.SetAutomationId(open, "ws-open-" + Slug(g.Name));
            open.VerticalAlignment = VerticalAlignment.Center;
            open.Click += (_, _) => OpenWorkspace(wsId);
            Grid.SetColumn(open, 4); row.Children.Add(open);
            list.Children.Add(row);
        }
        p.Children.Add(new Border { Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Child = list });

        var foot = Ui.Text("Notebooks and tasks from every workspace show up together. The default workspace is where new notebooks and tasks go unless you pick another one. Quiet hours and reminders are in Notifications.",
            12.5, B("TextMuted"), lineHeight: 19).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; t.Margin = new Thickness(4, 14, 0, 0); });
        p.Children.Add(foot);
        return p;
    }

    private FrameworkElement WorkspaceDetail()
    {
        var info = FocusedInfo;
        if (info is null) { _section = "workspaces"; return WorkspacesList(); }
        var root = new StackPanel();
        var back = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 26, Padding = new Thickness(4, 0, 6, 0), HorizontalAlignment = HorizontalAlignment.Left };
        var bs = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        bs.Children.Add(new Icon("chevron-left", 13, B("Accent")) { VerticalAlignment = VerticalAlignment.Center });
        bs.Children.Add(Ui.Text("Workspaces", 13.5, B("Accent"), 500));
        back.Content = bs;
        AutomationProperties.SetAutomationId(back, "ws-back");
        AutomationProperties.SetName(back, "Back to Workspaces");
        back.Click += (_, _) => Show("workspaces");
        root.Children.Add(back);

        var head = new Grid { ColumnSpacing = 12, Margin = new Thickness(0, 14, 0, 16) };
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        head.Children.Add(WorkspaceIcons.Tile(_source, info.Id, 44, B));
        var title = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Spacing = 1 };
        title.Children.Add(Ui.Text(info.Name, 19, B("Text"), 700).With(t => AutomationProperties.SetAutomationId(t, "ws-detail-name")));
        title.Children.Add(Ui.Text(info.Role.Length > 0 ? char.ToUpperInvariant(info.Role[0]) + info.Role[1..] : "", 12.5, B("TextMuted")));
        Grid.SetColumn(title, 1); head.Children.Add(title);
        var btns = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        var act = Act("Activity", "ws-activity-btn");
        act.Click += (_, _) => Show("ws-activity");
        var trash = Act("Trash", "ws-trash-btn");
        trash.Click += (_, _) => Host?.OpenTrash();
        btns.Children.Add(act); btns.Children.Add(trash);
        Grid.SetColumn(btns, 2); head.Children.Add(btns);
        root.Children.Add(head);

        var admin = info.Role is "owner" or "admin";
        var tabs = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        var tabList = new List<(string Key, string Icon, string Label)> { ("ws-people", "users", "People"), ("ws-teams", "users-round", "Teams"), ("ws-tags", "tag", "Tags") };
        if (admin) tabList.Add(("ws-notebooks", "book-open", "Notebooks"));
        tabList.Add(("ws-general", "settings", "General"));
        foreach (var (key, icon, label) in tabList)
        {
            var on = _section == key;
            var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
            sp.Children.Add(new Icon(icon, 14, on ? B("Text") : B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
            sp.Children.Add(Ui.Text(label, 14, on ? B("Text") : B("TextMuted"), on ? 600 : 500));
            var tab = new Button
            {
                Style = Ui.Style("GhostButtonStyle"), Height = 36, Padding = new Thickness(12, 0, 12, 0), CornerRadius = new CornerRadius(0), Content = sp,
                BorderBrush = on ? B("Accent") : null, BorderThickness = new Thickness(0, 0, 0, on ? 2 : 0),
            };
            AutomationProperties.SetAutomationId(tab, "ws-tab-" + key[3..]);
            AutomationProperties.SetName(tab, label + (on ? " (selected)" : ""));
            var k = key;
            tab.Click += (_, _) => Show(k);
            tabs.Children.Add(tab);
        }
        root.Children.Add(tabs);
        root.Children.Add(new Border { Height = 1, Background = B("Border"), Margin = new Thickness(0, 0, 0, 18) });

        _inDetail = true;
        try
        {
            root.Children.Add(_section switch
            {
                "ws-teams" => WsTeams(),
                "ws-tags" => WsTags(),
                "ws-notebooks" when admin => WsNotebooks(),
                "ws-general" => WsGeneral(),
                "ws-activity" => WsActivity(),
                _ => WsPeople(),
            });
        }
        finally { _inDetail = false; }
        return root;
    }

    private FrameworkElement WsPeople()
    {
        if (Host is null) return Sentence("Not available.");
        var panel = PeopleDialogs.MembersPanel(Host, true);
        return Card(panel);
    }

    /// <summary>Owners/admins: every notebook of the workspace, its owner and who has access, never its content; Take over when nobody can manage it.</summary>
    private FrameworkElement WsNotebooks()
    {
        var p = Page("Notebooks", "Every notebook in this workspace, who owns it and who has access. You see names only, never what is in them.");
        var list = new StackPanel();
        AutomationProperties.SetAutomationId(list, "ws-notebooks-list");
        AutomationProperties.SetName(list, "Notebooks");
        var status = Sentence("Loading…", "ws-notebooks-status");
        p.Children.Add(Card(list));
        p.Children.Add(status);
        var wsId = _source.FocusedWorkspaceId;
        _ = Load();
        async Task Load()
        {
            if (wsId is null) return;
            var r = await _source.LoadAdminNotebooks(wsId);
            list.Children.Clear();
            if (!r.Ok || r.Value is null) { Say(status, r.Error ?? "Couldn't load the notebooks.", B("Danger")); return; }
            Say(status, r.Value.Count == 0 ? "No notebooks yet." : "", B("TextMuted"));
            AutomationProperties.SetItemStatus(list, "notebooks=" + r.Value.Count);
            var first = true;
            foreach (var n in r.Value)
            {
                var nb = n;
                if (!first) list.Children.Add(new Border { Height = 1, Background = B("Border"), Margin = new Thickness(0, 8, 0, 8) });
                first = false;
                var row = new Grid { ColumnSpacing = 10 };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                row.Children.Add(Tile(Ui.Hex(nb.ColorHex.StartsWith('#') && nb.ColorHex.Length == 7 ? nb.ColorHex : "#6366f1"), new SolidColorBrush(Microsoft.UI.Colors.White), nb.Name, 24).With(t => t.VerticalAlignment = VerticalAlignment.Top));
                var col = new StackPanel { Spacing = 2 };
                col.Children.Add(Ui.Text(nb.Name + (nb.InTrash ? " (in Trash)" : ""), 14, B("Text"), 600));
                col.Children.Add(Ui.Text("Owner: " + (nb.Mine ? "you" : nb.OwnerName ?? "a former member"), 12.5, B("TextMuted")));
                var who = nb.Grants.Count == 0 ? "Nobody can open it." : string.Join(", ", nb.Grants.Select(g => (g.Kind switch
                {
                    GrantKind.Workspace => "Everyone",
                    _ => g.Name.Length > 0 ? g.Name : g.Kind == GrantKind.Team ? "a Team" : "a member",
                }) + " (" + UnifiedRules.RoleLabel(g.Role) + ")"));
                col.Children.Add(Ui.Text(who, 12.5, B("TextMuted"), lineHeight: 18).With(t => { t.TextWrapping = TextWrapping.Wrap; t.TextTrimming = TextTrimming.None; }));
                Grid.SetColumn(col, 1); row.Children.Add(col);
                if (!nb.Grants.Any(g => g.Role == GrantLevel.Manage))
                {
                    var take = Act("Take over", "ws-takeover-" + Slug(nb.Name));
                    take.VerticalAlignment = VerticalAlignment.Top;
                    take.Click += async (_, _) =>
                    {
                        take.IsEnabled = false;
                        var err = await _source.TakeOverNotebook(nb.Id);
                        if (err is null) { Toast("You can manage “" + nb.Name + "” now"); await Load(); }
                        else { Say(status, err, B("Danger")); take.IsEnabled = true; }
                    };
                    Grid.SetColumn(take, 2); row.Children.Add(take);
                }
                list.Children.Add(row);
            }
        }
        return p;
    }
}
