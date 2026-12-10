using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;

namespace Notivelo.Windows.Views;

/// <summary>"Share…" on a notebook (unified workspaces; the web's NotebookShareDialog, docs/design/screens/share-dialog.png): "In Work. Only the people, Teams and
/// everyone listed here can open it." A search box adds a person or a Team of the notebook's workspace with the role picked beside it (View / Edit / Manage); each
/// grant has its own role picker and an x; the "Everyone in Work" row sits under a rule (its picker has "No access"). Opens right after a notebook is made (it is
/// private to its creator until shared). Only Manage holders can change it. Core: share_candidates, notebook_grants, add_notebook_grant, remove_notebook_grant.</summary>
internal static class NotebookShareDialog
{
    public static void Show(ShellHost h, string notebookId, string name, bool justCreated = false)
    {
        var o = h.Overlay; var src = h.Source;
        Brush B(string k) => PageDialogs.Br(o, k);
        var wsId = src.WorkspaceOfNotebook(notebookId) ?? src.CurrentWorkspaceId ?? "";
        var wsName = src.Workspaces.FirstOrDefault(w => w.Id == wsId)?.Name ?? "this workspace";
        var panel = PageDialogs.Named("notebook-share-dialog", "Share " + name);
        OverlayHost.Layer? layer = null;
        var lead = (justCreated ? "Only you can open it so far. " : "") + $"In {wsName}. Only the people, Teams and everyone listed here can open it.";
        panel.Children.Add(PageDialogs.Header(o, $"Share “{name}”", lead, () => layer?.Close(), "nbshare-x"));

        // add row: search + role for the next grant
        var addRole = GrantLevel.Edit;
        var addRow = new Grid { ColumnSpacing = 8 };
        addRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        addRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });
        var input = PageDialogs.Field(o, "nbshare-input", "Add people or Teams");
        addRow.Children.Add(input);
        Button? addRoleBtn = null;
        addRoleBtn = RolePicker(o, () => addRole, r => { addRole = r; if (addRoleBtn is not null) SetRoleText(o, addRoleBtn, r); }, "nbshare-add-role", false);
        Grid.SetColumn(addRoleBtn, 1);
        addRow.Children.Add(addRoleBtn);
        panel.Children.Add(addRow);
        var suggest = new StackPanel();
        panel.Children.Add(suggest);

        var rows = new StackPanel();
        var error = PageDialogs.Note(o, "", true, "nbshare-error");
        var note = PageDialogs.Note(o, "", false, "nbshare-note");
        error.Visibility = note.Visibility = Visibility.Collapsed;
        panel.Children.Add(new ScrollViewer { MaxHeight = 320, Content = rows, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
        panel.Children.Add(note);
        panel.Children.Add(error);
        var done = Dialogs.Btn(o, "Done", true, id: "nbshare-done");
        panel.Children.Add(PageDialogs.Foot(done));
        layer = PageDialogs.Open(o, 560, panel, 80);
        done.Click += (_, _) => layer.Close();

        NotebookGrantsInfo? data = null;
        ShareCandidatesInfo? cands = null;
        var busy = false;
        var canManage = src.NotebookGroups.SelectMany(g => g.Notebooks).FirstOrDefault(n => n.Id == notebookId)?.Role is not (GrantLevel.View or GrantLevel.Edit);
        void Fail(string? e) { error.Text = e ?? ""; error.Visibility = e is null ? Visibility.Collapsed : Visibility.Visible; }

        string PersonName(string id) => cands?.People.FirstOrDefault(p => p.Id == id) is { } m ? (m.Name.Length > 0 ? m.Name : m.Email) : data?.Grants.FirstOrDefault(g => g.PrincipalId == id)?.Name is { Length: > 0 } n ? n : "Former member";

        async Task Apply(Func<Task<PageToolResult<NotebookGrantsInfo>>> call)
        {
            if (busy) return;
            busy = true; Fail(null);
            var r = await call();
            busy = false;
            if (r.Ok) data = r.Value; else Fail(r.Error);
            Draw();
        }

        UIElement Row(UIElement who, GrantInfo? g, GrantKind kind, string principalId, string id, bool everyone)
        {
            var grid = new Grid { ColumnSpacing = 8, Margin = new Thickness(0, 5, 0, 5) };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(28) });
            grid.Children.Add(who);
            var current = g?.Role;
            var picker = RolePicker(o, () => current ?? GrantLevel.View, r => _ = Apply(() => src.AddGrant(notebookId, kind, principalId, r)), id + "-role", everyone,
                everyone ? () => { if (g is not null) _ = Apply(() => src.RemoveGrant(notebookId, kind, principalId)); } : null, noAccess: everyone && g is null);
            picker.IsEnabled = canManage;
            Grid.SetColumn(picker, 1);
            grid.Children.Add(picker);
            if (!everyone && g is not null)
            {
                var x = Ui.IconButton("x", 14, 26, 26, "Remove");
                AutomationProperties.SetAutomationId(x, id + "-remove");
                AutomationProperties.SetName(x, "Remove access");
                x.IsEnabled = canManage;
                x.Click += (_, _) => _ = Apply(() => src.RemoveGrant(notebookId, kind, principalId));
                Grid.SetColumn(x, 2);
                grid.Children.Add(x);
            }
            AutomationProperties.SetAutomationId(grid, id);
            AutomationProperties.SetName(grid, everyone ? "Everyone in " + wsName : id);
            AutomationProperties.SetItemStatus(grid, "role=" + (g?.Role.ToString() ?? "none"));
            return grid;
        }

        UIElement TeamWho(string teamName, int people)
        {
            var g = new Grid { ColumnSpacing = 8 };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.Children.Add(new Border { Width = 28, Height = 28, CornerRadius = new CornerRadius(8), Background = B("AccentSolid"),
                Child = new Icon("users-round", 15, B("TextOnAccent")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center } });
            var col = new StackPanel { Spacing = 1, VerticalAlignment = VerticalAlignment.Center };
            col.Children.Add(Ui.Text(teamName, 14, B("Text")));
            col.Children.Add(Ui.Text(UnifiedRules.TeamDetail(people), 12, B("TextMuted")));
            Grid.SetColumn(col, 1); g.Children.Add(col);
            return g;
        }

        UIElement EveryoneWho()
        {
            var g = new Grid { ColumnSpacing = 8 };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.Children.Add(new Border { Width = 28, Height = 28, CornerRadius = new CornerRadius(14), Background = B("BgHover"),
                Child = new Icon("globe", 15, B("Text2")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center } });
            var col = new StackPanel { Spacing = 1, VerticalAlignment = VerticalAlignment.Center };
            col.Children.Add(Ui.Text("Everyone in " + wsName, 14, B("Text")));
            col.Children.Add(Ui.Text(UnifiedRules.EveryoneDetail, 12, B("TextMuted")));
            Grid.SetColumn(col, 1); g.Children.Add(col);
            return g;
        }

        void Draw()
        {
            rows.Children.Clear();
            if (data is null) { rows.Children.Add(PageDialogs.Note(o, "Loading…")); return; }
            AutomationProperties.SetItemStatus(panel, $"grants={data.Grants.Count};manage={(canManage ? 1 : 0)};" + string.Join(",", data.Grants.Select(g => $"{g.Kind}:{g.PrincipalId}:{g.Role}")));
            foreach (var g in data.Grants.Where(g => g.Kind == GrantKind.User).OrderBy(g => g.PrincipalId == data.CreatedBy ? 0 : 1))
            {
                var m = cands?.People.FirstOrDefault(p => p.Id == g.PrincipalId);
                var label = PersonName(g.PrincipalId);
                var chip = g.PrincipalId == src.UserId ? (g.PrincipalId == data.CreatedBy ? "you, owner" : "you") : g.PrincipalId == data.CreatedBy ? "owner" : null;
                rows.Children.Add(Row(PageDialogs.Person(o, label, m?.Email ?? "", m?.Color ?? "#6366f1", chip), g, GrantKind.User, g.PrincipalId, "nbshare-user-" + g.PrincipalId, false));
            }
            foreach (var g in data.Grants.Where(g => g.Kind == GrantKind.Team))
            {
                var t = cands?.Teams.FirstOrDefault(x => x.Id == g.PrincipalId);
                rows.Children.Add(Row(TeamWho(t?.Name ?? (g.Name.Length > 0 ? g.Name : "Team"), t?.MemberIds.Count ?? 0), g, GrantKind.Team, g.PrincipalId, "nbshare-team-" + g.PrincipalId, false));
            }
            rows.Children.Add(new Border { Height = 1, Background = B("Border"), Margin = new Thickness(0, 6, 0, 6) });
            var all = data.Grants.FirstOrDefault(g => g.Kind == GrantKind.Workspace);
            rows.Children.Add(Row(EveryoneWho(), all, GrantKind.Workspace, wsId, "nbshare-everyone", true));
            note.Visibility = canManage ? Visibility.Collapsed : Visibility.Visible;
            note.Text = "Only people with Manage can change who has access.";
            input.IsEnabled = addRoleBtn.IsEnabled = canManage;
            DrawSuggest();
        }

        void DrawSuggest()
        {
            suggest.Children.Clear();
            var needle = input.Text.Trim();
            if (needle.Length == 0 || cands is null || data is null) return;
            var have = data.Grants.Select(g => (g.Kind, g.PrincipalId)).ToHashSet();
            var people = cands.People.Where(p => !have.Contains((GrantKind.User, p.Id)) && (p.Name + " " + p.Email).Contains(needle, StringComparison.OrdinalIgnoreCase)).Take(5);
            var teams = cands.Teams.Where(t => !have.Contains((GrantKind.Team, t.Id)) && t.Name.Contains(needle, StringComparison.OrdinalIgnoreCase)).Take(4);
            foreach (var p in people)
            {
                var pid = p.Id;
                var b = new Button { Style = Ui.Style("GhostButtonStyle"), Padding = new Thickness(6, 4, 6, 4), CornerRadius = new CornerRadius(6), HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left, Content = PageDialogs.Person(o, p.Name, p.Email, p.Color, p.Role == "viewer" ? "view only" : null) };
                AutomationProperties.SetAutomationId(b, "nbshare-suggest-" + pid); AutomationProperties.SetName(b, p.Name);
                b.Click += (_, _) => { input.Text = ""; _ = Apply(() => src.AddGrant(notebookId, GrantKind.User, pid, addRole)); };
                suggest.Children.Add(b);
            }
            foreach (var t in teams)
            {
                var tid = t.Id;
                var b = new Button { Style = Ui.Style("GhostButtonStyle"), Padding = new Thickness(6, 4, 6, 4), CornerRadius = new CornerRadius(6), HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left, Content = TeamWho(t.Name, t.MemberIds.Count) };
                AutomationProperties.SetAutomationId(b, "nbshare-suggest-team-" + tid); AutomationProperties.SetName(b, t.Name);
                b.Click += (_, _) => { input.Text = ""; _ = Apply(() => src.AddGrant(notebookId, GrantKind.Team, tid, addRole)); };
                suggest.Children.Add(b);
            }
            if (suggest.Children.Count == 0) suggest.Children.Add(PageDialogs.Note(o, $"No one in {wsName} matches “{needle}”.", id: "nbshare-nomatch"));
        }
        input.TextChanged += (_, _) => DrawSuggest();

        Draw();
        _ = Load();
        async Task Load()
        {
            var cr = await src.LoadShareCandidates(wsId);
            if (cr.Ok) cands = cr.Value;
            var r = await src.LoadGrants(notebookId);
            if (r.Ok) data = r.Value; else Fail(r.Error);
            if (!cr.Ok && r.Ok) Fail(cr.Error);
            Draw();
        }
    }

    private static void SetRoleText(OverlayHost o, Button b, GrantLevel? r)
    {
        var g = (Grid)b.Content;
        ((TextBlock)g.Children[0]).Text = r is { } x ? UnifiedRules.RoleLabel(x) : "No access";
        AutomationProperties.SetName(b, "Role: " + (r is { } y ? UnifiedRules.RoleLabel(y) : "No access"));
    }

    /// <summary>A select-looking button (the web's role &lt;select&gt;) that opens View / Edit / Manage (and "No access" for the Everyone row).</summary>
    private static Button RolePicker(OverlayHost o, Func<GrantLevel> current, Action<GrantLevel> pick, string id, bool offerNone, Action? none = null, bool noAccess = false)
    {
        Brush B(string k) => PageDialogs.Br(o, k);
        var g = new Grid { ColumnSpacing = 6 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.Children.Add(Ui.Text(noAccess ? "No access" : UnifiedRules.RoleLabel(current()), 13.5, B("Text"), 500));
        var chev = new Icon("chevron-down", 13, B("Text2")) { VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(chev, 1); g.Children.Add(chev);
        var b = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(12, 0, 10, 0), CornerRadius = new CornerRadius(7), HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch, BorderBrush = B("Border"), BorderThickness = new Thickness(1), Background = B("Bg"), Content = g,
        };
        AutomationProperties.SetAutomationId(b, id);
        AutomationProperties.SetName(b, "Role: " + (noAccess ? "No access" : UnifiedRules.RoleLabel(current())));
        b.Click += (_, _) =>
        {
            var cur = noAccess ? (GrantLevel?)null : current();
            var items = UnifiedRules.Roles.Select(r => new MenuEntry(UnifiedRules.RoleLabel(r), Click: () => pick(r), Check: cur == r, Id: id + "-" + UnifiedRules.RoleLabel(r).ToLowerInvariant(),
                Hint: r switch { GrantLevel.View => "Read only", GrantLevel.Edit => "Write pages", _ => "Edit + share" })).ToList();
            if (offerNone) items.Add(new MenuEntry("No access", Click: () => none?.Invoke(), Check: cur is null, Id: id + "-none"));
            PopupMenu.Show(o, items, b, id: "menu-" + id, width: 200);
        };
        return b;
    }
}
