using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>The pickers of the task sheet and quick add (Apple's TaskPickers.swift): assignee, team, tags (pick or create), due date, repeat and reminder. Each is a
/// popup menu under its row; a pick calls back with the choice and the caller writes it (the sheet through <see cref="INotesSource.UpdateTask"/>).</summary>
internal static class TaskPickers
{
    private static DateOnly Today => DateOnly.FromDateTime(DateTime.Now);

    // ---- assignee ----

    public static void Assignee(OverlayHost o, INotesSource src, FrameworkElement anchor, TaskDetailItem? d, Action<TaskPatch> patch) =>
        AssigneeMenu(o, src, anchor, d?.AssigneeId, id => patch(id is null ? new TaskPatch(ClearAssignee: true) : new TaskPatch(AssigneeId: id)), d?.TeamId);

    /// <summary>Who to assign (the web's AssigneeMenu): you pinned first, then everyone under their teams (subteams nested; a person in two teams is under both; people in no team last),
    /// Unassigned at the bottom. Typing flattens the list and shows each person's teams. <paramref name="teamId"/>: that team (and its subteams) comes first. Viewers are left out
    /// unless they are the current assignee. The teams are read first (a core call), so the menu opens a moment after the click.</summary>
    public static async void AssigneeMenu(OverlayHost o, INotesSource src, FrameworkElement anchor, string? current, Action<string?> pick, string? teamId = null, bool above = false, bool endAlign = false)
    {
        var teams = (await src.LoadTeams()).Value ?? Array.Empty<TeamDetail>();
        var me = src.UserId;
        var members = src.Members().Where(m => m.Role != "viewer" || m.Id == current).Select(m => (Id: m.Id, Name: m.Name.Length > 0 ? m.Name : m.Email, Email: m.Email, Color: m.Color)).ToList();
        if (members.Count == 0) members = src.People("").Select(p => (Id: p.Id, Name: p.Label, Email: p.Detail, Color: p.ColorHex ?? "#f59e0b")).ToList();
        var byId = members.ToDictionary(m => m.Id);
        var groups = Left11Rules.OwnTeamFirst(Left11Rules.GroupAssignees(teams, members.Select(m => (m.Id, m.Name)).ToList(), out var teamsOf), teams, teamId);
        const double height = 396;
        PopupMenu.Show(o, new[]
        {
            MenuEntry.Block((B, close) =>
            {
                var root = new StackPanel { Spacing = 4 };
                var input = new TextBox { PlaceholderText = "Search people…", FontSize = 14, Height = 34, Margin = new Thickness(0, 0, 0, 2), Visibility = members.Count > 6 ? Visibility.Visible : Visibility.Collapsed };
                AutomationProperties.SetAutomationId(input, "pick-assignee-search");
                AutomationProperties.SetName(input, "Search people");
                var list = new StackPanel();
                root.Children.Add(input);
                root.Children.Add(new ScrollViewer { MaxHeight = 300, Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
                var seen = new Dictionary<string, int>();

                void Row(string who, string name, string? color, bool you, string? where)
                {
                    var n = seen[who] = seen.GetValueOrDefault(who) + 1;      // a person under two teams: the first row keeps the plain id
                    var g = new Grid { ColumnSpacing = 10 };
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(18) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    g.Children.Add(Ui.Avatar(Initials(name), 18, color ?? "#f59e0b"));
                    var label = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, VerticalAlignment = VerticalAlignment.Center };
                    label.Children.Add(Ui.Text(name, 14, B("Text")));
                    if (you) label.Children.Add(Ui.Text("(you)", 13, B("TextMuted")));
                    if (where is not null) label.Children.Add(Ui.Text("· " + where, 12, B("TextMuted")));
                    Grid.SetColumn(label, 1); g.Children.Add(label);
                    if (current == who) { var chk = new Icon("check", 14, B("Accent")); Grid.SetColumn(chk, 2); g.Children.Add(chk); }
                    var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = g };
                    AutomationProperties.SetAutomationId(b, "pick-assignee-" + who + (n > 1 ? "-" + n : ""));
                    AutomationProperties.SetName(b, name);
                    b.Click += (_, _) => { close(); pick(who); };
                    list.Children.Add(b);
                }

                void Heading(string text, int depth)
                {
                    var h = Ui.Text(text.ToUpperInvariant(), 11, B("TextMuted"), 600, tracking: 0.04).With(t => t.Margin = new Thickness(10 + 12 * depth, 6, 10, 4));
                    AutomationProperties.SetAutomationId(h, "pick-assignee-group-" + PopupMenu.Slug(text));
                    AutomationProperties.SetName(h, text);
                    list.Children.Add(h);
                }

                void Draw()
                {
                    list.Children.Clear(); seen.Clear();
                    var q = input.Text.Trim();
                    if (q.Length > 0)
                    {
                        var hits = members.Where(m => (m.Name + " " + m.Email + " " + string.Join(" ", teamsOf.GetValueOrDefault(m.Id) ?? Array.Empty<string>())).Contains(q, StringComparison.CurrentCultureIgnoreCase))
                            .OrderBy(m => m.Name, StringComparer.CurrentCultureIgnoreCase).ToList();
                        foreach (var m in hits) Row(m.Id, m.Name, m.Color, m.Id == me, teamsOf.TryGetValue(m.Id, out var tl) ? string.Join(", ", tl) : null);
                        if (hits.Count == 0) list.Children.Add(Ui.Text("No matches.", 13, B("TextMuted")).With(t => t.Margin = new Thickness(10, 6, 10, 6)));
                        return;
                    }
                    if (me is not null && byId.TryGetValue(me, out var self)) Row(self.Id, self.Name, self.Color, true, null);
                    foreach (var grp in groups)
                    {
                        Heading(grp.Name.Length > 0 ? grp.Name : "Assign to", grp.Depth);
                        foreach (var id in grp.Direct.Where(id => grp.Name.Length > 0 || id != me))
                            Row(id, byId[id].Name, byId[id].Color, id == me, null);
                    }
                }

                input.TextChanged += (_, _) => Draw();
                Draw();
                var none = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
                var ng = new Grid { ColumnSpacing = 10 };
                ng.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(18) });
                ng.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                ng.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                ng.Children.Add(new Icon("user-round", 15, B("TextMuted")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
                var nl = Ui.Text("Unassigned", 14, B("Text")); Grid.SetColumn(nl, 1); ng.Children.Add(nl);
                if (current is null) { var chk = new Icon("check", 14, B("Accent")); Grid.SetColumn(chk, 2); ng.Children.Add(chk); }
                none.Content = ng;
                AutomationProperties.SetAutomationId(none, "pick-assignee-none");
                AutomationProperties.SetName(none, "Unassigned");
                none.Click += (_, _) => { close(); pick(null); };
                root.Children.Add(Ui.HLine(B("Border")).With(l => l.Margin = new Thickness(-6, 4, -6, 4)));
                root.Children.Add(none);
                input.Loaded += (_, _) => { if (input.Visibility == Visibility.Visible) input.Focus(FocusState.Programmatic); };
                return root;
            }, height),
        }, anchor, id: "menu-pick-assignee", width: 300, above: above, endAlign: endAlign);
    }

    private static string Initials(string name)
    {
        var parts = name.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return parts.Length == 0 ? "?" : parts.Length == 1 ? parts[0][..1].ToUpperInvariant() : (parts[0][..1] + parts[^1][..1]).ToUpperInvariant();
    }

    // ---- team ----

    public static void Team(OverlayHost o, INotesSource src, FrameworkElement anchor, string? current, Action<TaskPatch> patch) =>
        TeamMenu(o, src, anchor, current, id => patch(id is null ? new TaskPatch(ClearTeam: true) : new TaskPatch(TeamId: id)));

    public static void TeamMenu(OverlayHost o, INotesSource src, FrameworkElement anchor, string? current, Action<string?> pick)
    {
        var items = new List<MenuEntry> { new("No team", "users", () => pick(null), Hint: current is null ? "✓" : null, Id: "pick-team-none") };
        var teams = src.Teams();
        foreach (var t in teams)
        {
            var id = t.Id;
            items.Add(new MenuEntry(t.Label, null, () => pick(id), Hint: current == id ? "✓" : null, TileColor: t.Color, Id: "pick-team-" + id));
        }
        if (teams.Count == 0) items.Add(new MenuEntry("No teams in this workspace", Heading: true));
        PopupMenu.Show(o, items, anchor, id: "menu-pick-team");
    }

    // ---- tags: pick any number, or type a new one ----

    public static void Tags(OverlayHost o, INotesSource src, FrameworkElement anchor, IEnumerable<string> current, Action<TaskPatch> patch) =>
        TagsMenu(o, src, anchor, current, ids => patch(new TaskPatch(TagIds: ids)));

    public static void TagsMenu(OverlayHost o, INotesSource src, FrameworkElement anchor, IEnumerable<string> current, Action<string[]> changed, bool above = false)
    {
        var sel = new List<string>(current);
        const double height = 292;
        PopupMenu.Show(o, new[]
        {
            MenuEntry.Block((B, close) =>
            {
                var root = new StackPanel { Spacing = 4 };
                var input = new TextBox { PlaceholderText = "Find or create a tag…", MaxLength = 40, FontSize = 14, Height = 34, Margin = new Thickness(0, 0, 0, 2) };
                AutomationProperties.SetAutomationId(input, "pick-tag-input");
                AutomationProperties.SetName(input, "Find or create a tag");
                var list = new StackPanel();
                var scroll = new ScrollViewer { MaxHeight = 220, Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
                root.Children.Add(input); root.Children.Add(scroll);

                void Row(string text, string? color, bool on, string id, Action click)
                {
                    var g = new Grid { ColumnSpacing = 10 };
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(18) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    g.Children.Add(color is null ? new Icon("plus", 15, B("TextMuted")) : new Border { Width = 10, Height = 10, CornerRadius = new CornerRadius(5), Background = Ui.Hex(color), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
                    var label = Ui.Text(text, 14, B("Text")); Grid.SetColumn(label, 1); g.Children.Add(label);
                    if (on) { var chk = new Icon("check", 14, B("Accent")); Grid.SetColumn(chk, 2); g.Children.Add(chk); }
                    var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 32, Padding = new Thickness(10, 0, 10, 0), CornerRadius = new CornerRadius(6), HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = g };
                    AutomationProperties.SetAutomationId(b, id);
                    AutomationProperties.SetName(b, text + (on ? " (selected)" : ""));
                    b.Click += (_, _) => click();
                    list.Children.Add(b);
                }

                void Draw()
                {
                    list.Children.Clear();
                    var q = input.Text.TrimStart().TrimStart('#').Trim();
                    var all = src.Tags();
                    var shown = all.Where(t => q.Length == 0 || t.Name.Contains(q, StringComparison.OrdinalIgnoreCase)).ToList();
                    foreach (var t in shown)
                    {
                        var tag = t;
                        Row(t.Name, t.Color, sel.Contains(t.Id), "pick-tag-" + PopupMenu.Slug(t.Name), () => { Toggle(tag.Id); });
                    }
                    if (q.Length > 0 && !all.Any(t => string.Equals(t.Name, q, StringComparison.OrdinalIgnoreCase)))
                        Row("Create tag “" + q + "”", null, false, "pick-tag-create", () => _ = Create(q));
                    if (list.Children.Count == 0) list.Children.Add(Ui.Text("No tags yet. Type a name to make one.", 13, B("TextMuted")).With(t => t.Margin = new Thickness(10, 6, 10, 6)));
                }

                void Toggle(string id)
                {
                    if (!sel.Remove(id)) sel.Add(id);
                    changed(sel.ToArray());
                    Draw();
                }

                async Task Create(string name)
                {
                    var made = await src.CreateTag(name);
                    if (made is null) { input.Text = ""; Draw(); return; }
                    if (!sel.Contains(made.Id)) sel.Add(made.Id);
                    changed(sel.ToArray());
                    input.Text = "";
                    Draw();
                }

                input.TextChanged += (_, _) => Draw();
                input.KeyDown += (_, e) =>
                {
                    if (e.Key != global::Windows.System.VirtualKey.Enter) return;
                    e.Handled = true;
                    var q = input.Text.TrimStart().TrimStart('#').Trim();
                    if (q.Length == 0) { close(); return; }
                    var hit = src.Tags().FirstOrDefault(t => string.Equals(t.Name, q, StringComparison.OrdinalIgnoreCase));
                    if (hit is not null) { Toggle(hit.Id); input.Text = ""; Draw(); } else _ = Create(q);
                };
                input.Loaded += (_, _) => input.Focus(FocusState.Programmatic);
                Draw();
                return root;
            }, height),
        }, anchor, id: "menu-pick-tags", width: 280, above: above);
    }

    // ---- due date: a few days, then any day ----

    public static void Due(OverlayHost o, FrameworkElement anchor, string? current, Action<TaskPatch> patch) =>
        DueMenu(o, anchor, current, day => patch(day is null ? new TaskPatch(ClearDue: true) : new TaskPatch(DueDate: day)));

    /// <summary>The web's DueMenu: Today, Tomorrow, This weekend (not on a Saturday), Next week (each with its weekday), No date (when there is one), then a month to pick
    /// any day. The current day is ticked.</summary>
    public static void DueMenu(OverlayHost o, FrameworkElement anchor, string? current, Action<string?> pick, bool above = false)
    {
        var today = Today;
        var add = ((int)DayOfWeek.Monday - (int)today.DayOfWeek + 7) % 7;
        var nextMonday = today.AddDays(add == 0 ? 7 : add);
        var weekend = today.AddDays(((int)DayOfWeek.Saturday - (int)today.DayOfWeek + 7) % 7);
        MenuEntry Day(string label, string icon, DateOnly d, string id)
        {
            var day = TaskLogic.Day(d);
            return new(label, icon, () => pick(day), Hint: d.ToString("ddd"), Check: current == day, Id: id);
        }
        var items = new List<MenuEntry>
        {
            Day("Today", "sun", today, "pick-due-today"),
            Day("Tomorrow", "sunrise", today.AddDays(1), "pick-due-tomorrow"),
        };
        if (weekend != today) items.Add(Day("This weekend", "calendar-days", weekend, "pick-due-weekend"));
        items.Add(Day("Next week", "calendar-clock", nextMonday, "pick-due-nextweek"));
        if (current is not null) items.Add(new("No date", "ban", () => pick(null), Id: "pick-due-none"));
        items.Add(MenuEntry.Sep());
        items.Add(MenuEntry.Block((B, close) =>
        {
            var cv = new CalendarView
            {
                SelectionMode = CalendarViewSelectionMode.Single, IsTodayHighlighted = true, Width = 300, MaxWidth = 300,
                FirstDayOfWeek = global::Windows.Globalization.DayOfWeek.Monday, CornerRadius = new CornerRadius(8),
            };
            if (TaskLogic.ParseDay(current) is { } cur)
            {
                var dt = new DateTimeOffset(cur.Year, cur.Month, cur.Day, 12, 0, 0, TimeSpan.Zero);
                cv.SelectedDates.Add(dt); cv.SetDisplayDate(dt);
            }
            AutomationProperties.SetAutomationId(cv, "pick-due-calendar");
            AutomationProperties.SetName(cv, "Pick a date");
            cv.SelectedDatesChanged += (_, e) =>
            {
                if (e.AddedDates.Count == 0) return;
                var d = e.AddedDates[0];
                close();
                pick(TaskLogic.Day(new DateOnly(d.Year, d.Month, d.Day)));
            };
            return new Border { Padding = new Thickness(0, 4, 0, 4), Child = cv };
        }, 372));
        PopupMenu.Show(o, items, anchor, id: "menu-pick-due", width: 320, above: above);
    }

    /// <summary>The web's PriorityMenu: Priority 1-3 with their coloured filled flags and No priority, hints p1-p4, the current one ticked (4 = none).</summary>
    public static void PriorityMenu(OverlayHost o, FrameworkElement anchor, int current, Action<int> pick, bool above = false)
    {
        var items = new List<MenuEntry>();
        for (var p = 1; p <= 4; p++)
        {
            var v = p;
            items.Add(new MenuEntry(p == 4 ? "No priority" : "Priority " + p, "flag", () => pick(v), Hint: "p" + p, Check: current == p, Id: "pick-priority-" + p,
                IconTone: p switch { 1 => "P1", 2 => "P2", 3 => "P3", _ => "TextMuted" }, IconFilled: p < 4));
        }
        PopupMenu.Show(o, items, anchor, id: "menu-pick-priority", width: 220, above: above);
    }

    // ---- repeat: the web's presets anchored on the due date, and Custom… (CustomRepeatDialog) ----

    public static void Repeat(OverlayHost o, FrameworkElement anchor, Notivelo.Native.TaskRecurrence? current, string? due, Action<TaskPatch> patch)
    {
        var anchorDay = due ?? TaskLogic.Day(Today);
        var items = new List<MenuEntry>();
        var presets = TaskLogic.Presets(anchorDay);
        // as the web: a rule on a task without a date sets the date to the rule's first day
        void Apply(N.TaskRecurrence rule) => patch(new TaskPatch(DueDate: due is null ? TaskLogic.FirstOccurrence(rule, TaskLogic.Day(Today)) : null, Recurrence: rule));
        for (var i = 0; i < presets.Count; i++)
        {
            var rule = presets[i].Rule;
            items.Add(new MenuEntry(presets[i].Label, "repeat", () => Apply(rule), Check: current is not null && TaskLogic.Key(current) == TaskLogic.Key(rule), Id: "pick-repeat-" + i));
        }
        // a rule the presets don't hold (made on another device, or custom) is shown ticked beside Custom…, kept, and can be cleared
        var custom = current is not null && presets.All(p => TaskLogic.Key(p.Rule) != TaskLogic.Key(current));
        items.Add(MenuEntry.Sep());
        items.Add(new MenuEntry("Custom…", null, () => CustomRepeatDialog.Show(o, current, anchorDay, Apply), Hint: custom ? TaskLogic.Describe(current!, due) : null, Check: custom, Id: "pick-repeat-custom"));
        if (current is not null)
            items.Add(new MenuEntry("Does not repeat", "x", () => patch(new TaskPatch(ClearRecurrence: true)), Id: "pick-repeat-none"));
        PopupMenu.Show(o, items, anchor, id: "menu-pick-repeat", width: 340);
    }

    // ---- reminder: before the due time, or at a fixed time ----

    public static void Reminder(OverlayHost o, INotesSource src, FrameworkElement anchor, bool hasDue, Action<ReminderInput> add)
    {
        var items = new List<MenuEntry>();
        if (hasDue)
        {
            items.Add(MenuEntry.Label("Before it is due"));
            foreach (var r in TaskLogic.Relative)
            {
                var m = r.Minutes;
                items.Add(new MenuEntry(r.Label, "bell", () => add(new ReminderInput(m, null)), Id: "pick-reminder-" + m));
            }
            items.Add(MenuEntry.Sep());
        }
        items.Add(new MenuEntry("At a time…", "clock", () => AtTime(o, anchor, add), Id: "pick-reminder-at"));
        PopupMenu.Show(o, items, anchor, id: "menu-pick-reminder", width: 280);
    }

    private static void AtTime(OverlayHost o, FrameworkElement anchor, Action<ReminderInput> add)
    {
        PopupMenu.Show(o, new[]
        {
            MenuEntry.Block((B, close) =>
            {
                var sp = new StackPanel { Spacing = 8, Padding = new Thickness(4) };
                var date = new CalendarDatePicker { Date = DateTimeOffset.Now.AddHours(1), MinDate = DateTimeOffset.Now.Date, FirstDayOfWeek = global::Windows.Globalization.DayOfWeek.Monday, HorizontalAlignment = HorizontalAlignment.Stretch };
                var time = new TimePicker { ClockIdentifier = "24HourClock", MinuteIncrement = 5, Time = DateTime.Now.AddHours(1).TimeOfDay, HorizontalAlignment = HorizontalAlignment.Stretch };
                AutomationProperties.SetAutomationId(date, "pick-reminder-date"); AutomationProperties.SetName(date, "Reminder date");
                AutomationProperties.SetAutomationId(time, "pick-reminder-time"); AutomationProperties.SetName(time, "Reminder time");
                var ok = Dialogs.Btn(o, "Add", true, id: "pick-reminder-add");
                ok.Click += (_, _) =>
                {
                    var d = date.Date ?? DateTimeOffset.Now;
                    var local = new DateTime(d.Year, d.Month, d.Day, time.Time.Hours, time.Time.Minutes, 0, DateTimeKind.Local);
                    close();
                    add(new ReminderInput(null, local.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.000'Z'", System.Globalization.CultureInfo.InvariantCulture)));
                };
                sp.Children.Add(date); sp.Children.Add(time); sp.Children.Add(ok);
                return sp;
            }, 160),
        }, anchor, id: "menu-pick-reminder-at", width: 280);
    }
}
