using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.System;

namespace Notivelo.Windows.Views;

/// <summary>A task row acts in place (the web's TaskRow with TaskControls' DueChip, PriorityChip, AssigneeChip): the due chip opens the date menu, the flag the priority
/// menu, the avatar the assignee menu, the tags the tag picker, the page chip opens the page, a click on the title edits it in place (Enter or leaving saves, Esc
/// cancels; people who may not edit get the panel). Empty fields show a faint chip while the row is hovered or has the keyboard. Only the row's empty space, or the
/// "Open details" button at its right end (on hover), opens the side panel. While selecting, the row's items are inert: a click anywhere picks the row.</summary>
internal sealed partial class TasksView
{
    /// <summary>The row's parts that show only on hover or keyboard focus (<c>collapse</c>: they take no room until then, as the web's empty meta chips).</summary>
    private sealed class HoverParts
    {
        public readonly List<(FrameworkElement El, bool Collapse)> Items = new();
        /// <summary>A chip's menu is open: the parts stay shown (the menu takes the keyboard) until the pointer leaves the row.</summary>
        private bool _pinned;
        public void Add(FrameworkElement el, bool collapse) { Items.Add((el, collapse)); Show(el, collapse, false); }
        public void Set(bool on) { if (!on && _pinned) return; foreach (var (el, c) in Items) Show(el, c, on); }
        public void Pin() { _pinned = true; Set(true); }
        public void Unpin() => _pinned = false;
        private static void Show(FrameworkElement el, bool collapse, bool on)
        {
            if (collapse) el.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
            else el.Opacity = on ? 1 : 0;
        }
    }

    /// <summary>The meta line under the title: due, priority, team, tags, workspace, page.</summary>
    private StackPanel MetaLine(TaskItem t, bool live, HoverParts hover)
    {
        var meta = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, Margin = new Thickness(0, 3, 0, 0), MinHeight = 22 };
        var edit = live && t.Editable;

        // due: CalendarDays 13 + words in the tone colour; empty: the icon alone, muted, on hover
        if (t.DueLabel is not null || edit)
        {
            var tone = t.DueLabel is null ? B("TextMuted") : TaskParts.ToneBrush(B, t.Tone);
            // the web's DueChip: the day, then the time in the locale's format
            var words = t.DueLabel is null ? null : t.DueTime is { Length: > 0 } tm ? t.DueLabel + " " + TaskLogic.FormatTime(tm) : t.DueLabel;
            var content = words is null ? (FrameworkElement)new Icon("calendar-days", 13, tone) { VerticalAlignment = VerticalAlignment.Center } : TaskParts.IconText("calendar-days", 13, words, 12, tone, tone);
            if (edit)
            {
                var keepTone = t.DueLabel is not null && t.Tone is DueTone.Overdue or DueTone.Today;   // the web's due-overdue / due-today colours win over the hover accent
                var chip = Chip(hover, content, "task-due-" + t.Id, t.DueLabel is null ? L10n.TaskRowSetDue : "Due " + t.DueLabel, b =>
                {
                    if (Host is null) return;
                    TaskPickers.DueMenu(Host.Overlay, b, _source.GetTaskDetail(t.Id)?.DueDate, day => _source.UpdateTask(t.Id, day is null ? new TaskPatch(ClearDue: true) : new TaskPatch(DueDate: day)));
                }, keepTone ? null : tone);
                if (t.DueLabel is null) hover.Add(chip, true);
                meta.Children.Add(chip);
            }
            else meta.Children.Add(content);
            // the web's DueChip: a repeating task's date carries the repeat icon
            if (t.Recurring && t.DueLabel is not null) meta.Children.Add(Indicator("repeat", 11, "Repeats", "task-repeat-" + t.Id));
        }

        // priority: the filled flag in its colour; none: an outline flag on hover
        if (t.Priority > 0 || edit)
        {
            var pb = TaskParts.PriorityBrush(B, t.Priority);
            var flag = new Icon("flag", 13, pb) { Fill = t.Priority > 0 ? pb : null, VerticalAlignment = VerticalAlignment.Center };
            if (edit)
            {
                var chip = Chip(hover, flag, "task-priority-" + t.Id, t.Priority > 0 ? "Priority " + t.Priority : L10n.TaskRowSetPriority, b =>
                {
                    if (Host is null) return;
                    TaskPickers.PriorityMenu(Host.Overlay, b, t.Priority is >= 1 and <= 3 ? t.Priority : 4, p => _source.UpdateTask(t.Id, new TaskPatch(Priority: p)));
                }, t.Priority > 0 ? null : B("TextMuted"));
                AutomationProperties.SetItemStatus(chip, "priority=" + t.Priority);
                if (t.Priority == 0) hover.Add(chip, true);
                meta.Children.Add(chip);
            }
            else meta.Children.Add(flag);
        }

        if (t.Team is not null) meta.Children.Add(TaskParts.IconText("users-round", 13, t.Team, 12, Ui.Hex("#0ea5e9"), B("TextMuted")));

        // tags: pills tinted with the tag's colour; one click opens the tag picker; none: a tag icon on hover
        if (t.Tags.Count > 0 || edit)
        {
            var known = _source.Tags();
            var pills = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, VerticalAlignment = VerticalAlignment.Center };
            foreach (var name in t.Tags) pills.Children.Add(TagPill(name, known.FirstOrDefault(x => string.Equals(x.Name, name, StringComparison.OrdinalIgnoreCase))?.Color));
            if (t.Tags.Count == 0) pills.Children.Add(new Icon("tag", 13, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
            if (edit)
            {
                var chip = Chip(hover, pills, "task-tags-" + t.Id, t.Tags.Count == 0 ? L10n.TaskRowAddTags : "Tags: " + string.Join(", ", t.Tags), b =>
                {
                    if (Host is null) return;
                    var d = _source.GetTaskDetail(t.Id);
                    TaskPickers.TagsMenu(Host.Overlay, _source, b, d?.TagIds ?? Array.Empty<string>(), ids => _source.UpdateTask(t.Id, new TaskPatch(TagIds: ids)));
                }, t.Tags.Count == 0 ? B("TextMuted") : null);
                AutomationProperties.SetItemStatus(chip, "tags=" + string.Join(",", t.Tags));
                if (t.Tags.Count == 0) hover.Add(chip, true);
                meta.Children.Add(chip);
            }
            else meta.Children.Add(pills);
        }

        // the web's row indicators: the checklist under the task in its note (its count only), a description, and (open tasks) a repeat without a date and a reminder to come
        if (t.ChecklistTotal > 0)
        {
            var all = t.ChecklistDone == t.ChecklistTotal;
            var chip = TaskParts.IconText("square-check", 12, $"{t.ChecklistDone}/{t.ChecklistTotal}", 12, all ? B("Success") : B("TextMuted"), all ? B("Success") : B("TextMuted"));
            ToolTipService.SetToolTip(chip, $"Checklist in the note: {t.ChecklistDone} of {t.ChecklistTotal} ticked");
            AutomationProperties.SetAutomationId(chip, "task-checklist-" + t.Id);
            meta.Children.Add(chip);
        }
        if (t.HasDescription) meta.Children.Add(Indicator("text-align-start", 13, "Has description", "task-desc-" + t.Id));
        if (!t.Done && t.Recurring && t.DueLabel is null) meta.Children.Add(Indicator("repeat", 12, "Repeats", "task-repeat-" + t.Id));
        if (!t.Done && t.HasReminder) meta.Children.Add(Indicator("bell", 12, "Has reminder", "task-reminder-" + t.Id));

        if (t.WorkspaceName is not null) meta.Children.Add(WorkspaceChips.Label(t.WorkspaceName, B));

        // the page the task lives on: a link (also for people who may only view)
        if (t.PageTitle is not null)
        {
            var content = TaskParts.IconText("file-text", 13, t.PageTitle, 12, B("TextMuted"), B("TextMuted"));
            if (live && t.PageId is { } page) meta.Children.Add(Chip(hover, content, "task-page-" + t.Id, L10n.TaskRowOpenPage(t.PageTitle), _ => { Host?.OpenPage(page); TaskFlash.Start(t.Id); }, B("TextMuted")));
            else meta.Children.Add(content);
        }
        return meta;
    }

    /// <summary>A small muted icon in the row's meta line (the web's task-ind), named for screen readers.</summary>
    private FrameworkElement Indicator(string icon, double size, string name, string id)
    {
        var i = new Icon(icon, size, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center };
        var holder = new Border { Child = i, VerticalAlignment = VerticalAlignment.Center, Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent) };
        AutomationProperties.SetName(holder, name);
        AutomationProperties.SetAutomationId(holder, id);
        ToolTipService.SetToolTip(holder, name);
        return holder;
    }

    /// <summary>The assignee at the row's right end: the avatar opens the assignee menu (people by team, Unassigned); nobody: a dashed circle on hover.</summary>
    private FrameworkElement? AssigneeChip(TaskItem t, bool live, HoverParts hover)
    {
        // built the same way while selecting (the chip, or the unassigned chip's hidden room), so the row doesn't move; the row makes it inert (no hits, no tab stop)
        var edit = t.Editable;
        if (!t.Assigned && !edit) return null;
        FrameworkElement face = t.Assignee is not null
            ? Ui.Avatar(t.Assignee, 20)
            : t.AssigneeUnnamed ? Ui.UnnamedAvatar(20, B("BgActive"), B("BorderStrong"), B("TextMuted"))
            : new Ellipse { Width = 20, Height = 20, Stroke = B("BorderStrong"), StrokeThickness = 1.5, StrokeDashArray = new DoubleCollection { 2, 2 } };
        if (!edit) { face.VerticalAlignment = VerticalAlignment.Top; face.Margin = new Thickness(0, 2, 0, 0); return face; }
        var chip = Chip(hover, face, "task-assignee-" + t.Id, !t.Assigned ? L10n.TaskRowAssign : t.Assignee is null ? TaskPeopleRules.AssignedToSomeoneElse : "Assigned: " + t.Assignee, b =>
        {
            if (Host is null) return;
            var d = _source.GetTaskDetail(t.Id);
            TaskPickers.AssigneeMenu(Host.Overlay, _source, b, d?.AssigneeId, who => _source.UpdateTask(t.Id, who is null ? new TaskPatch(ClearAssignee: true) : new TaskPatch(AssigneeId: who)), d?.TeamId, endAlign: true);
        }, null);
        chip.CornerRadius = new CornerRadius(10);
        chip.VerticalAlignment = VerticalAlignment.Top;
        chip.Margin = new Thickness(0, 2, 0, 0);
        if (!live) chip.IsTabStop = false;
        if (!t.Assigned) hover.Add(chip, false);
        return chip;
    }

    /// <summary>"Open details" at the row's right end, on hover or keyboard focus: the side panel. The only click that opens it (Devon's task-row spec, 2026-12-10).</summary>
    private Button OpenButton(TaskItem t, HoverParts hover)
    {
        var b = Ui.IconButton("chevron-right", 15, 24, 24, L10n.TaskRowOpenDetails);
        b.VerticalAlignment = VerticalAlignment.Top;
        b.Margin = new Thickness(-4, -1, -6, 0);
        AutomationProperties.SetAutomationId(b, "task-open-" + t.Id);
        AutomationProperties.SetName(b, L10n.TaskRowOpenNamed(t.Title));
        b.Tapped += (_, e) => e.Handled = true;
        b.Click += (_, _) => Host?.OpenTask(t.Id);
        hover.Add(b, false);
        return b;
    }

    /// <summary>The title: a click edits it in place (people who may not edit get the panel). A Ctrl or Shift click, or a click while selecting, goes to the row (it picks).</summary>
    private FrameworkElement TitlePart(TaskItem t, bool live)
    {
        var title = Ui.Text(t.Title.Length == 0 ? "Untitled task" : t.Title, 14, t.Done || t.Title.Length == 0 ? B("TextMuted") : B("Text"), lineHeight: 19.6);
        title.TextWrapping = TextWrapping.Wrap;
        if (t.Done) title.TextDecorations = global::Windows.UI.Text.TextDecorations.Strikethrough;
        if (!live) return title;
        var host = new CursorGrid { Background = new SolidColorBrush(Colors.Transparent), HorizontalAlignment = HorizontalAlignment.Left, Children = { title } };
        if (t.Editable) { host.Shape = Microsoft.UI.Input.InputSystemCursorShape.IBeam; ToolTipService.SetToolTip(host, L10n.TaskRowClickToRename); }
        AutomationProperties.SetAutomationId(host, "task-title-" + t.Id);
        AutomationProperties.SetName(host, t.Title);
        host.Tapped += (_, e) =>
        {
            if (_sel.Active || KeyDownNow(VirtualKey.Control) || KeyDownNow(VirtualKey.Shift)) return;
            e.Handled = true;
            if (t.Editable) StartRename(t.Id);   // a viewer's title does nothing: only the open button opens the panel (Devon's task-row spec)
        };
        return host;
    }

    /// <summary>A tag pill (LOOK 4.10): 18 high, radius 9, the tag's colour at 16 % behind, its text the tag colour 70 % into the text colour.</summary>
    private Border TagPill(string name, string? colour)
    {
        var c = Ui.ColorOf(colour ?? "#94a3b8");
        var text = B("Text") is SolidColorBrush tb ? tb.Color : Colors.Black;
        byte Mix(byte a, byte b) => (byte)Math.Round(a * 0.7 + b * 0.3);
        var fg = new SolidColorBrush(global::Windows.UI.Color.FromArgb(255, Mix(c.R, text.R), Mix(c.G, text.G), Mix(c.B, text.B)));
        return new Border
        {
            Height = 18, CornerRadius = new CornerRadius(9), Padding = new Thickness(6, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center,
            Background = new SolidColorBrush(c) { Opacity = 0.16 },
            Child = Ui.Text(name, 12, fg, 500).With(x => { x.VerticalAlignment = VerticalAlignment.Center; x.LineHeight = 18; }),
        };
    }

    /// <summary>A meta chip button: no fill; on hover its words and icon turn the accent (<paramref name="tint"/>: the colour to go back to; null keeps the colours).</summary>
    private Button Chip(HoverParts hover, FrameworkElement content, string id, string name, Action<Button> click, Brush? tint)
    {
        var b = new Button { Style = Ui.Style("ChipButtonStyle"), Content = content, MinHeight = 20, VerticalAlignment = VerticalAlignment.Center, CornerRadius = new CornerRadius(4) };
        AutomationProperties.SetAutomationId(b, id);
        AutomationProperties.SetName(b, name);
        ToolTipService.SetToolTip(b, name);
        b.Tapped += (_, e) => e.Handled = true;
        b.DoubleTapped += (_, e) => e.Handled = true;
        b.Click += (_, _) => { hover.Pin(); click(b); };   // its menu takes the keyboard: the empty chips stay until the pointer leaves the row
        if (tint is not null)
        {
            b.PointerEntered += (_, _) => Recolour(content, B("Accent"));
            b.PointerExited += (_, _) => Recolour(content, tint);
        }
        return b;
    }

    private static void Recolour(DependencyObject el, Brush brush)
    {
        switch (el)
        {
            case TextBlock tb: tb.Foreground = brush; return;
            case Icon ic: ic.Tint = brush; return;
            case Panel p: foreach (var c in p.Children) Recolour(c, brush); return;
        }
    }
}
