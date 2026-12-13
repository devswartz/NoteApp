using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Windows.Foundation;
using Windows.System;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>Quick add (Apple's QuickAdd.swift, LOOK 4.12): one line of natural language ("Review proposal tomorrow 3pm p1 @alex every week"), read by the core's
/// <c>parse_quick_add</c>, with the words it found shown as chips. Due date and priority can be set from their chips (they win over the line). Enter adds the
/// task and closes, Ctrl+Enter adds it and keeps the dialog for the next one. The task is made by <see cref="INotesSource.AddTask"/>.</summary>
internal sealed class QuickAddDialog
{
    /// <summary>Where it was opened from: the page whose Task button was used, a day to start from (the Calendar), or words to start with.</summary>
    public sealed record Seed(string? PageId = null, string? DueDate = null, string Text = "");

    private readonly ShellHost _h;
    private readonly OverlayHost _o;
    private readonly Seed _seed;
    private readonly TextBox _text = new();
    private readonly TextBox _desc = new();
    private readonly WrapPanel _chips = new() { HorizontalSpacing = 8, VerticalSpacing = 8 };
    private readonly TextBlock _error = new();
    private Button _ok = null!;
    private OverlayHost.Layer? _layer;
    private string? _dueOverride;
    private bool _dueCleared;
    private byte? _priorityOverride;
    // the chips' pickers win over the words in the line: an assignee ("" = unassigned), a team, the tags (names)
    private string? _assigneeId;
    private string? _teamId;
    private List<string>? _tagNames;
    private bool _busy;
    // unified workspaces: a standalone task's workspace and who sees it (default: you + the assignee; optionally a Team or everyone)
    private string? _wsId;
    private TaskAudienceKind _audience = TaskAudienceKind.Private;
    private string? _audienceTeamId, _audienceTeamName;
    private N.QuickAddResult _q = Empty("");

    public static void Show(ShellHost host, Seed? seed = null)
    {
        if (host.Overlay.IsOpen) return;
        new QuickAddDialog(host, seed ?? new Seed()).Open();
    }

    private QuickAddDialog(ShellHost h, Seed seed) { _h = h; _o = h.Overlay; _seed = seed; }

    private Brush B(string k) => ThemeBrushes.Get(k, _o);

    private static N.QuickAddResult Empty(string text) => new(text.Trim(), null, null, null, null, null, Array.Empty<string>(), null, Array.Empty<N.QuickAddToken>());

    private static string TodayString => DateOnly.FromDateTime(DateTime.Now).ToString("yyyy-MM-dd");

    private static N.QuickAddResult Parse(string text)
    {
        try { return N.NvCore.ParseQuickAdd(text, TodayString); }
        catch (Exception) { return Empty(text); }   // the core library isn't loaded (a unit-test host): the line is the title
    }

    private string? Due => _dueCleared ? null : _dueOverride ?? _q.DueDate ?? _seed.DueDate;
    private byte Priority => _priorityOverride ?? _q.Priority ?? 4;
    private bool Ready => _q.Title.Trim().Length > 0 && !_busy;

    private void Open()
    {
        _text.Style = Ui.Style("PlainTextBoxStyle"); _desc.Style = Ui.Style("PlainTextBoxStyle");
        _text.PlaceholderText = "e.g. Review proposal tomorrow 3pm p1 @alex every week";
        _text.FontSize = 17; _text.FontWeight = new global::Windows.UI.Text.FontWeight(600);
        _text.BorderThickness = new Thickness(0); _text.Background = new SolidColorBrush(Colors.Transparent); _text.CornerRadius = new CornerRadius(0);
        _text.Padding = new Thickness(0, 5, 0, 5); _text.Text = _seed.Text;
        AutomationProperties.SetAutomationId(_text, "quickadd-input");
        AutomationProperties.SetName(_text, "Task");
        _desc.PlaceholderText = "Description"; _desc.FontSize = 14; _desc.AcceptsReturn = true; _desc.TextWrapping = TextWrapping.Wrap; _desc.MaxHeight = 110;
        _desc.BorderThickness = new Thickness(0); _desc.Background = new SolidColorBrush(Colors.Transparent); _desc.CornerRadius = new CornerRadius(0);
        _desc.Padding = new Thickness(0, 4, 0, 6);
        AutomationProperties.SetAutomationId(_desc, "quickadd-desc");
        AutomationProperties.SetName(_desc, "Description");

        _error.FontSize = 12.5; _error.Foreground = B("Danger"); _error.TextWrapping = TextWrapping.Wrap; _error.Visibility = Visibility.Collapsed;
        var cancel = Dialogs.Btn(_o, "Cancel", false, id: "quickadd-cancel");
        _ok = Dialogs.Btn(_o, "Add task", true, id: "quickadd-ok");
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Padding = new Thickness(0, 12, 0, 0) };
        cancel.Height = 44; _ok.Height = 44; row.Spacing = 6;
        row.Children.Add(cancel); row.Children.Add(_ok);
        // the web's qa-keys hint at the footer's left: Enter adds, Ctrl+Enter adds and keeps the dialog for the next one
        var foot = new Grid();
        var keys = Ui.Text(Notivelo.Windows.Text.L10n.QuickAddKeyHintCtrl, 12, B("TextMuted"));
        keys.VerticalAlignment = VerticalAlignment.Center; keys.Margin = new Thickness(0, 12, 0, 0);
        AutomationProperties.SetAutomationId(keys, "quickadd-keys");
        foot.Children.Add(keys);
        foot.Children.Add(row);
        var footer = new Border { BorderBrush = B("Border"), BorderThickness = new Thickness(0, 1, 0, 0), Margin = new Thickness(0, 12, 0, 0), Child = foot };

        var panel = new StackPanel();
        panel.Children.Add(_text);
        panel.Children.Add(_desc);
        panel.Children.Add(_chips);
        panel.Children.Add(_error);
        panel.Children.Add(footer);
        var card = Dialogs.Card(_o, 560, panel);
        card.Padding = new Thickness(16, 12, 16, 12);
        AutomationProperties.SetAutomationId(panel, "quickadd-card");
        AutomationProperties.SetName(panel, "Quick add");
        _layer = _o.Show(card, HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, 98, 0, 0));

        cancel.Click += (_, _) => _layer?.Close();
        _ok.Click += (_, _) => Submit(false);
        _text.TextChanged += (_, _) => Refresh();
        _text.KeyDown += (_, e) => Key(e);
        _desc.KeyDown += (_, e) => { if (e.Key == VirtualKey.Enter && Ctrl()) { e.Handled = true; Submit(true); } };
        _text.Loaded += (_, _) => _text.Focus(FocusState.Programmatic);
        _h.Source.LoadTaskExtras(null);   // the teams and tags the chips pick from
        Refresh();
    }

    private static bool Ctrl() => InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);

    private void Key(Microsoft.UI.Xaml.Input.KeyRoutedEventArgs e)
    {
        if (e.Key != VirtualKey.Enter) return;
        e.Handled = true;
        Submit(Ctrl());
    }

    /// <summary>Read the line again and draw the chips for what it says.</summary>
    private void Refresh()
    {
        _q = Parse(_text.Text);
        _ok.IsEnabled = Ready;
        _chips.Children.Clear();
        var due = Due;
        Chip("quickadd-due", "calendar-days", due is null ? "Due date" : DueWords(due, _q.DueTime), due is not null, DueMenu);
        var pr = Priority;
        Chip("quickadd-priority", "flag", pr < 4 ? "P" + pr : "Priority", pr < 4, PriorityMenu, pr < 4 ? TaskParts.PriorityBrush(B, pr) : null);
        AssigneeChip();
        var team = _teamId is { } tid ? _h.Source.Teams().FirstOrDefault(x => x.Id == tid)?.Label : _teamCleared ? null : _q.Team is { } t ? "+" + t : null;
        Chip("quickadd-team", "users", team ?? "Team", team is not null, TeamPick);
        var tags = Tags;
        Chip("quickadd-tags", "tag", tags.Count == 0 ? "Tags" : string.Join(", ", tags.Select(x => "#" + x)), tags.Count > 0, TagsPick);
        if (_q.Recurrence is { } rule)
        {
            string label;
            try { label = N.NvCore.DescribeRecurrence(rule, due); } catch (Exception) { label = "Repeats " + rule.Freq; }
            Chip("quickadd-repeat", "repeat", label, true, null);
        }
        if (_seed.PageId is { } pid) Chip("quickadd-page", "file-text", _h.Source.PageTitleOf(pid) is { Length: > 0 } title ? title : "Untitled", false, null);
        else
        {
            var src = _h.Source;
            // tasks across workspaces (design §4): the single selected workspace, else a picker ("Add to") over the selected ones the user may add to (never a
            // viewer's), starting on the last used, else the default workspace
            var targets = src.QuickAddTargets();
            if (_wsId is not null && targets.Workspaces.Count > 0 && targets.Workspaces.All(w => w.Id != _wsId)) _wsId = null;
            _wsId ??= targets.DefaultWorkspaceId ?? UnifiedRules.TaskWorkspace(src.TaskWorkspaceFilter, src.DefaultWorkspaceId, src.Workspaces);
            var wsName = src.Workspaces.FirstOrDefault(w => w.Id == _wsId)?.Name;
            if (targets.Asks) Chip("quickadd-workspace", "building-complex", Notivelo.Windows.Text.L10n.TasksQuickAddWorkspace + ": " + (wsName ?? "Workspace"), false, WorkspacePick);
            var who = _audience switch { TaskAudienceKind.Team => "Team: " + (_audienceTeamName ?? "?"), TaskAudienceKind.Workspace => "Everyone in " + (wsName ?? "the workspace"), _ => UnifiedRules.AudienceLabel(_audience) };
            Chip("quickadd-audience", _audience == TaskAudienceKind.Private ? "lock" : "users-round", who, _audience != TaskAudienceKind.Private, AudiencePick);
        }
    }

    private void WorkspacePick(Button anchor) =>
        PopupMenu.Show(_o, _h.Source.QuickAddTargets().Workspaces.Select(w => new MenuEntry(w.Name, Click: () =>
        {
            if (w.Id != _wsId) { _wsId = w.Id; if (_audience == TaskAudienceKind.Team) { _audience = TaskAudienceKind.Private; _audienceTeamId = _audienceTeamName = null; } }
            Picked();
        }, Check: w.Id == _wsId, Id: "quickadd-ws-" + PopupMenu.Slug(w.Name))).ToList(), anchor, id: "menu-quickadd-workspace", width: 220);

    /// <summary>Who sees the new task: you and the assignee (default), a Team of the task's workspace (and its subteams), or everyone in it.</summary>
    private async void AudiencePick(Button anchor)
    {
        var ws = _wsId;
        var wsName = _h.Source.Workspaces.FirstOrDefault(w => w.Id == ws)?.Name ?? "the workspace";
        var teams = ws is null ? Array.Empty<TeamInfo>() : await _h.Source.TeamsOf(ws);
        var items = new List<MenuEntry>
        {
            new(UnifiedRules.AudienceLabel(TaskAudienceKind.Private), "lock", () => { _audience = TaskAudienceKind.Private; _audienceTeamId = _audienceTeamName = null; Picked(); },
                Check: _audience == TaskAudienceKind.Private, Id: "quickadd-audience-private"),
            new("Everyone in " + wsName, "globe", () => { _audience = TaskAudienceKind.Workspace; _audienceTeamId = _audienceTeamName = null; Picked(); },
                Check: _audience == TaskAudienceKind.Workspace, Id: "quickadd-audience-workspace"),
        };
        if (teams.Count > 0) { items.Add(MenuEntry.Sep()); items.Add(MenuEntry.Label("A Team")); }
        foreach (var t in teams)
        {
            var team = t;
            items.Add(new MenuEntry(t.Label, "users-round", () => { _audience = TaskAudienceKind.Team; _audienceTeamId = team.Id; _audienceTeamName = team.Name; Picked(); },
                Check: _audience == TaskAudienceKind.Team && _audienceTeamId == t.Id, Id: "quickadd-audience-team-" + PopupMenu.Slug(t.Name)));
        }
        PopupMenu.Show(_o, items, anchor, id: "menu-quickadd-audience", width: 260);
    }

    private static string DueWords(string day, string? time)
    {
        var s = day;
        if (DateOnly.TryParseExact(day, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var d))
        {
            var diff = d.DayNumber - DateOnly.FromDateTime(DateTime.Now).DayNumber;
            s = diff == 0 ? "Today" : diff == 1 ? "Tomorrow" : diff == -1 ? "Yesterday" : d.ToString("ddd d MMM");
        }
        return time is { Length: > 0 } ? s + " " + TaskLogic.FormatTime(time) : s;
    }

    private void Chip(string id, string icon, string label, bool active, Action<Button>? menu, Brush? iconBrush = null)
    {
        var fg = active ? B("Accent") : B("Text2");
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        sp.Children.Add(new Icon(icon, 13, iconBrush ?? fg) { VerticalAlignment = VerticalAlignment.Center });
        sp.Children.Add(Ui.Text(label, 13, fg, 600));
        sp.MaxWidth = 220;
        var b = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 42, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(8), Content = sp,
            Background = active ? B("AccentSoft") : B("Bg"), BorderBrush = B("Border"), BorderThickness = new Thickness(active ? 0 : 1),
        };
        AutomationProperties.SetAutomationId(b, id);
        AutomationProperties.SetName(b, label);
        // what the chip sets, on hover (Mac audit 57): its label may be a value ("Tomorrow", "P1")
        var tip = id switch { "quickadd-due" => "Due date", "quickadd-priority" => "Priority", "quickadd-team" => "Team", "quickadd-tags" => "Tags", "quickadd-workspace" => "Workspace", "quickadd-audience" => "Who sees it", _ => null };
        if (tip is not null && menu is not null) ToolTipService.SetToolTip(b, tip);
        if (menu is not null) b.Click += (_, _) => menu(b);
        _chips.Children.Add(b);
    }

    private List<string> Tags => _tagNames ?? _q.Tags.ToList();

    /// <summary>The assignee chip: a picked person, else the @name of the line, else you.</summary>
    private void AssigneeChip()
    {
        string label; UIElement lead; var active = true;
        if (_assigneeId is { Length: 0 }) { label = "Unassigned"; lead = new Icon("user-round", 13, B("TextMuted")); active = false; }
        else if (_assigneeId is { } who && _h.Source.People("").FirstOrDefault(x => x.Id == who) is { Label: { } name }) { label = name; lead = Ui.Avatar(Initials(name), 14); }
        else if (_assigneeId is null && _q.Assignee is { } m) { label = "@" + m; lead = new Icon("user-round", 13, B("Accent")); }
        else { label = "Me"; lead = Ui.Avatar(_h.Source.Workspace.UserInitials, 14); active = false; }
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        sp.Children.Add(lead);
        sp.Children.Add(Ui.Text(label, 13, active && label != "Me" ? B("Accent") : B("Text2"), 600));
        sp.MaxWidth = 220;
        var b = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 42, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(8), Content = sp,
            Background = _assigneeId is { Length: > 0 } || (_assigneeId is null && _q.Assignee is not null) ? B("AccentSoft") : B("Bg"), BorderBrush = B("Border"), BorderThickness = new Thickness(1),
        };
        AutomationProperties.SetAutomationId(b, "quickadd-assignee");
        AutomationProperties.SetName(b, label);
        ToolTipService.SetToolTip(b, "Assignee");
        b.Click += (_, _) => AssigneePick(b);
        _chips.Children.Add(b);
    }

    private static string Initials(string name)
    {
        var parts = name.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return parts.Length >= 2 ? (parts[0][..1] + parts[^1][..1]).ToUpperInvariant() : name.Length > 1 ? name[..2].ToUpperInvariant() : name.ToUpperInvariant();
    }

    private void Picked() { Refresh(); _text.Focus(FocusState.Programmatic); }

    private void AssigneePick(Button anchor) =>
        TaskPickers.AssigneeMenu(_o, _h.Source, anchor, _assigneeId ?? (_q.Assignee is null ? _h.Source.UserId : null), id => { _assigneeId = id ?? ""; Picked(); });

    private void TeamPick(Button anchor) =>
        TaskPickers.TeamMenu(_o, _h.Source, anchor, _teamId, id => { _teamId = id; if (id is null) _teamCleared = true; Picked(); });

    private bool _teamCleared;

    private void TagsPick(Button anchor)
    {
        var known = _h.Source.Tags();
        var current = Tags.Select(n => known.FirstOrDefault(t => string.Equals(t.Name, n, StringComparison.OrdinalIgnoreCase))?.Id).Where(i => i is not null).Select(i => i!).ToList();
        TaskPickers.TagsMenu(_o, _h.Source, anchor, current, ids =>
        {
            var all = _h.Source.Tags();
            _tagNames = ids.Select(i => all.FirstOrDefault(t => t.Id == i)?.Name).Where(n => n is not null).Select(n => n!).ToList();
            Refresh();
        });
    }

    /// <summary>The web's DueMenu (shared with the task sheet): Today, Tomorrow, This weekend, Next week, No date and a month to pick any day.</summary>
    private void DueMenu(Button anchor) =>
        TaskPickers.DueMenu(_o, anchor, Due, day =>
        {
            if (day is null) { _dueCleared = true; _dueOverride = null; }
            else { _dueCleared = false; _dueOverride = day; }
            Picked();
        });

    private void PriorityMenu(Button anchor)
    {
        MenuEntry P(byte n) => new(n == 4 ? "No priority" : "Priority " + n, "flag", () => { _priorityOverride = n; Refresh(); _text.Focus(FocusState.Programmatic); }, Check: Priority == n, Id: "quickadd-priority-" + n);
        PopupMenu.Show(_o, new[] { P(1), P(2), P(3), P(4) }, anchor, id: "menu-quickadd-priority", width: 200);
    }

    private async void Submit(bool keepOpen)
    {
        if (!Ready) return;
        var q = _q;
        var due = Due;
        if (due is null && q.DueTime is not null) due = TodayString;   // the web's convenience: a time with no day is today
        var task = new NewTask(q.Title.Trim(), _desc.Text.Trim(), Priority, due, _dueCleared ? null : q.DueTime, q.Recurrence, q.Assignee, _teamCleared ? null : q.Team, Tags, _seed.PageId, _assigneeId, _audience == TaskAudienceKind.Team ? _audienceTeamId : _teamId,
            _audience, _seed.PageId is null ? _wsId : null);
        _busy = true; Refresh();
        var err = await _h.Source.AddTask(task);
        _busy = false;
        if (err is not null) { _error.Text = err; _error.Visibility = Visibility.Visible; Refresh(); return; }
        _h.Toast("Task added");
        if (keepOpen)
        {
            _error.Visibility = Visibility.Collapsed;
            _desc.Text = ""; _dueOverride = null; _dueCleared = false; _priorityOverride = null; _assigneeId = null; _teamId = null; _teamCleared = false; _tagNames = null;
            _text.Text = "";
            Refresh();
            _text.Focus(FocusState.Programmatic);
        }
        else _layer?.Close();
    }
}

/// <summary>Children left to right, wrapping to the next line when the width runs out.</summary>
internal sealed class WrapPanel : Panel
{
    public double HorizontalSpacing { get; set; }
    public double VerticalSpacing { get; set; }

    protected override Size MeasureOverride(Size available)
    {
        double x = 0, y = 0, rowH = 0, maxW = 0;
        foreach (var c in Children)
        {
            c.Measure(new Size(available.Width, double.PositiveInfinity));
            var s = c.DesiredSize;
            if (x > 0 && x + s.Width > available.Width) { y += rowH + VerticalSpacing; x = 0; rowH = 0; }
            x += s.Width + HorizontalSpacing; rowH = Math.Max(rowH, s.Height); maxW = Math.Max(maxW, x - HorizontalSpacing);
        }
        return new Size(maxW, y + rowH);
    }

    protected override Size ArrangeOverride(Size final)
    {
        double x = 0, y = 0, rowH = 0;
        foreach (var c in Children)
        {
            var s = c.DesiredSize;
            if (x > 0 && x + s.Width > final.Width) { y += rowH + VerticalSpacing; x = 0; rowH = 0; }
            c.Arrange(new Rect(x, y, s.Width, s.Height));
            x += s.Width + HorizontalSpacing; rowH = Math.Max(rowH, s.Height);
        }
        return final;
    }
}
