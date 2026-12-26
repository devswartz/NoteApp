using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Views;

/// <summary>What one bulk bar acts on. <see cref="Prefix"/> starts every AutomationId ("note-bulk" on a page, "bulk" on the Tasks lists); <see cref="Sticky"/>: the
/// "Select tasks" mode is on (the bar shows with nothing picked, actions keep the mode, Done ends it); <see cref="Selectable"/>: how many tasks there are to pick
/// (All shows while fewer are picked); <see cref="After"/> runs after an action (lets the picks go; the mode stays), <see cref="End"/> on Done / clear;
/// <see cref="Page"/>: the page the picks are on (the task clipboard's source), null on the Tasks lists.</summary>
internal sealed record TaskBulkSpec(string Prefix, IReadOnlyList<string> Ids, bool Sticky, int Selectable, Action SelectAll, Action After, Action End, string? Page, bool CanEdit = true);

/// <summary>One action on picked tasks (<see cref="TaskBulkBar.Actions"/>): <see cref="Key"/> ends its AutomationIds and names it in the bar's fold levels;
/// <see cref="Run"/> gets the element its picker opens at.</summary>
internal sealed record TaskAction(string Key, string Icon, string Label, Action<FrameworkElement> Run, string? Hint = null, bool Danger = false);

/// <summary>The one bulk bar for picked tasks (the web's NoteBulkBar.tsx), shared by a page's select mode and the Tasks lists: with nothing picked in "Select tasks"
/// mode "Click tasks to select them" + Select all + Done; then "N tasks" + All, Complete/Reopen, Due, Assign, Priority, Tags, Move…, Cut, Copy, ⋯ (Copy link,
/// Break free from page), Delete and Done (the actions are <see cref="Actions"/>, which a task line's menu on a page shares). Each change is one request with one Undo where the source has one. The menus open above their buttons (the bar sits at
/// the bottom edge) and reuse the task pickers.</summary>
internal static class TaskBulkBar
{
    /// <summary>The bar's card. <paramref name="buttons"/> hears the Due and Assign buttons ("due", "assign"), for the lists' D and A keys. The card holds the bar in
    /// several widths (labels, icons only, then lower-priority actions folded into "⋯") and shows the first that fits the width it is given (<see cref="FitPanel"/>);
    /// the count, Delete and Done never fold.</summary>
    public static StackPanel Build(ShellHost? host, INotesSource src, Func<string, Brush> B, TaskBulkSpec s, Action<string, Button>? buttons = null)
    {
        var fit = new FitPanel();
        var perLevel = new List<Dictionary<string, Button>>();
        for (var lv = 0; lv <= 4; lv++)
        {
            var mine = new Dictionary<string, Button>();
            perLevel.Add(mine);
            fit.Children.Add(Row(host, src, B, s, lv, (k, b) => mine[k] = b));
        }
        if (buttons is not null)
        {
            foreach (var kv in perLevel[0]) buttons(kv.Key, kv.Value);
            fit.Picked = i => { foreach (var kv in perLevel[i]) buttons(kv.Key, kv.Value); };
        }
        var card = Card(B, fit, s.Prefix, s.Ids.Count);
        host?.Overlay.KeepToastsAbove(card);
        return card;
    }

    /// <summary>Which actions fold into "⋯" at a fit level (0 labels, 1 icons only, 2 to 4 fold more).</summary>
    private static HashSet<string> Folded(int lv) => lv switch
    {
        < 2 => new(),
        2 => new() { "tags", "copy", "cut" },
        3 => new() { "tags", "copy", "cut", "move", "priority", "assign" },
        _ => new() { "tags", "copy", "cut", "move", "priority", "assign", "due", "all", "complete" },
    };

    private static StackPanel Row(ShellHost? host, INotesSource src, Func<string, Brush> B, TaskBulkSpec s, int lv, Action<string, Button> buttons)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, Padding = new Thickness(8, 6, 8, 6) };
        var icons = lv >= 1;
        var fold = Folded(lv);
        var ids = s.Ids.ToList();
        var n = ids.Count;
        if (n == 0)
        {
            // "Select tasks" with nothing picked yet: a hint, Select all, Done
            var hint = Ui.Text(L10n.TaskSelectClickToSelect, 13, B("TextMuted"), 600);
            hint.Margin = new Thickness(8, 0, 8, 0); hint.VerticalAlignment = VerticalAlignment.Center;
            AutomationProperties.SetAutomationId(hint, s.Prefix + "-count");
            AutomationProperties.SetName(hint, L10n.TaskSelectClickToSelect);
            AutomationProperties.SetItemStatus(hint, "count=0");
            if (!icons) row.Children.Add(hint);
            row.Children.Add(icons ? Btn(B, "check-check", null, s.Prefix + "-all", _ => s.SelectAll(), name: L10n.TaskSelectSelectAll) : Small(B, L10n.TaskSelectSelectAll, s.Prefix + "-all", s.SelectAll));
            row.Children.Add(DoneButton(B, s));
            return row;
        }

        var count = Ui.Text(BulkRules.Count(n), 13, B("Text"), 600);
        count.Margin = new Thickness(8, 0, 4, 0); count.VerticalAlignment = VerticalAlignment.Center;
        AutomationProperties.SetAutomationId(count, s.Prefix + "-count");
        AutomationProperties.SetName(count, BulkRules.Count(n));
        AutomationProperties.SetItemStatus(count, "count=" + n);
        row.Children.Add(count);
        var showAll = s.Sticky && s.Selectable > n;
        if (showAll && !fold.Contains("all")) row.Children.Add(icons ? Btn(B, "check-check", null, s.Prefix + "-all", _ => s.SelectAll(), name: L10n.TaskSelectAll) : Small(B, L10n.TaskSelectAll, s.Prefix + "-all", s.SelectAll));

        var on = NoteTasks.Supported;
        var o = host?.Overlay;
        var acts = Actions(host, src, s, above: true);

        // a bar action: a button, or (folded) a row of the "⋯" menu that runs the same click anchored on that menu's button
        var inMore = new List<(string Label, string Icon, Action<Button> Click)>();
        Button? Act(string key, string icon, string label, Action<Button> click)
        {
            if (fold.Contains(key)) { inMore.Add((label, icon, click)); return null; }
            var btn = Btn(B, icon, icons ? null : label, s.Prefix + "-" + key, click, name: label);
            row.Children.Add(btn);
            return btn;
        }

        // Complete … Copy as buttons; Copy link and Break free in "⋯"; Delete last (it never folds)
        foreach (var a in acts.Where(x => x.Key is not ("copy-link" or "break-free" or "delete")))
        {
            var btn = Act(a.Key, a.Icon, a.Label, b => a.Run(b));
            if (btn is not null && a.Key is ("due" or "assign")) buttons(a.Key, btn);
        }
        var allFolded = showAll && fold.Contains("all");
        if (on || inMore.Count > 0 || allFolded)
        {
            var extra = acts.Where(x => x.Key is "copy-link" or "break-free").ToList();
            var more = Btn(B, "ellipsis", null, s.Prefix + "-more", b =>
            {
                if (o is null) return;
                var menu = new List<MenuEntry>();
                if (allFolded) menu.Add(new(L10n.TaskSelectAll, "check-check", s.SelectAll, Id: s.Prefix + "-all"));
                foreach (var (label, icon, click) in inMore) menu.Add(new(label, icon, () => click(b), Id: s.Prefix + "-more-" + label.ToLowerInvariant().TrimEnd('…')));
                if (extra.Count > 0 && menu.Count > 0) menu.Add(MenuEntry.Sep());
                foreach (var a in extra) menu.Add(new(a.Label, a.Icon, () => a.Run(b), Id: s.Prefix + "-" + a.Key));
                // the web's "⋯": Make subtask of…, Promote, then "Move to workspace" with the workspaces the tasks may go to
                foreach (var a in MoreActions(host, src, s)) menu.Add(a);
                PopupMenu.Show(o, menu, b, id: s.Prefix + "-more-menu", width: 230, above: true);
            }, name: "More");
            row.Children.Add(more);
        }
        // delete the picked tasks the user may change; view-only ones stay and the toast says so
        if (acts.FirstOrDefault(x => x.Key == "delete") is { } del)
            row.Children.Add(Btn(B, del.Icon, icons ? null : del.Label, s.Prefix + "-delete", b => del.Run(b), danger: true, name: del.Label));
        row.Children.Add(DoneButton(B, s));
        return row;
    }

    /// <summary>The actions on picked tasks, in the bar's order and with its labels: Complete/Reopen, Due, Assign, Priority, Tags, Move…, Cut (where the tasks may
    /// be changed), Copy, Copy link(s), Break free from page, Delete. The bar shows them as its buttons and "⋯" rows; a task line's menu on a page lists the same
    /// rows for its one task (Devon: the line menu and the note's bar lacked what the Tasks tab offers). <paramref name="above"/>: the pickers open above their
    /// anchor (the bar sits at the bottom edge).</summary>
    internal static List<TaskAction> Actions(ShellHost? host, INotesSource src, TaskBulkSpec s, bool above)
    {
        var ids = s.Ids.ToList();
        var n = ids.Count;
        var items = ids.Select(src.FindTask).Where(t => t is not null).Select(t => t!).ToList();
        var allDone = BulkRules.AllDone(items);
        var on = NoteTasks.Supported;
        var o = host?.Overlay;
        var list = new List<TaskAction>();

        // one change on every picked task of any workspace (tasks across workspaces): the ones the user can't change are left alone and the toast says how many
        // ("2 not changed: view only"); Undo takes back what changed; then the picks are let go (the mode stays)
        void Patch(TaskPatch patch, string said) => Report(host, src, src.BulkPatchAcross(ids, patch), said, s.After);
        void Done(bool done) => Report(host, src, src.BulkCompleteAcross(ids, done), done ? "Completed" : "Reopened", s.After);

        if (s.CanEdit)
        {
            list.Add(new("complete", allDone ? "rotate-ccw" : "circle-check", allDone ? "Reopen" : "Complete", _ => Done(!allDone)));
            list.Add(new("due", "calendar-days", "Due", b =>
            {
                if (o is not null) TaskPickers.DueMenu(o, b, null, day => Patch(day is null ? new TaskPatch(ClearDue: true) : new TaskPatch(DueDate: day), "Rescheduled"), above: above);
            }));
            list.Add(new("assign", "user-round", "Assign", b =>
            {
                if (o is not null) AssignMenu(o, src, b, ids, who => Patch(who is null ? new TaskPatch(ClearAssignee: true) : new TaskPatch(AssigneeId: who), "Reassigned"), above);
            }));
            list.Add(new("priority", "flag", "Priority", b =>
            {
                if (o is not null) TaskPickers.PriorityMenu(o, b, 0, p => Patch(new TaskPatch(Priority: p), "Priority set"), above: above);
            }));
            list.Add(new("tags", "tag", "Tags", b => { if (o is not null) TagsMenu(o, host, src, b, ids, s.After, above); }));
            if (on)
            {
                list.Add(new("move", "folder-input", "Move…", _ => TaskActions.MoveTo(host, src, ids, s.After)));
                list.Add(new("cut", "scissors", "Cut", _ => { TaskClipboard.Clip(src, N.TaskClipOp.Cut, ids, s.Page); s.After(); }, Hint: "Ctrl+X"));
            }
        }
        if (on)
        {
            list.Add(new("copy", "copy", "Copy", _ => { TaskClipboard.Clip(src, N.TaskClipOp.Copy, ids, s.Page); s.After(); }, Hint: "Ctrl+C"));
            list.Add(new("copy-link", "link-2", n == 1 ? "Copy link" : "Copy links", _ =>
            {
                if (TaskClipboard.Clip(src, N.TaskClipOp.Link, ids, s.Page)) host?.Toast(n == 1 ? "Link copied: paste it into a note" : "Links copied: paste them into a note");
                s.After();
            }));
            var onPage = items.Where(t => t.PageId is not null).Select(t => t.Id).ToList();
            if (s.CanEdit && onPage.Count > 0) list.Add(new("break-free", "link-2-off", "Break free from page", _ => { TaskActions.Detach(host, src, onPage); s.After(); }));
        }
        if (s.CanEdit)
            list.Add(new("delete", "trash", "Delete", _ =>
            {
                var (ok, viewOnly) = TasksAcrossRules.Partition(ids, i => src.FindTask(i)?.Editable);
                Delete(host, src, ok, s.After);
                if (viewOnly > 0) host?.Toast(L10n.TasksBulkSkippedViewOnly(viewOnly), true);
            }, Danger: true));
        return list;
    }

    /// <summary>The "⋯" rows after Copy link and Break free (the web's BulkActions menu): "Make subtask of…" (a picker of the open top-level tasks), "Promote"
    /// (when a picked task is a subtask) and, with more than one workspace the user may change tasks in, "Move to workspace" and those workspaces. Only where the
    /// tasks may be changed; the view-only ones among the picked are left alone (the web's onEditable).</summary>
    internal static List<MenuEntry> MoreActions(ShellHost? host, INotesSource src, TaskBulkSpec s)
    {
        var menu = new List<MenuEntry>();
        if (!s.CanEdit || !NoteTasks.Supported) return menu;
        var (ids, _) = TasksAcrossRules.Partition(s.Ids, i => src.FindTask(i)?.Editable);
        if (ids.Count == 0) return menu;
        menu.Add(new(L10n.TaskBulkMakeSubtaskOf, "list-indent-increase", () => TaskActions.PickParent(host, src, ids, s.After), Id: s.Prefix + "-subtask-of"));
        if (BulkRules.Promoted(ids, src.FindTask).Parent is not null)
            menu.Add(new(L10n.TaskBulkPromote, "list-indent-decrease", () => { TaskActions.Promote(host, src, ids); s.After(); }, Id: s.Prefix + "-promote"));
        var spaces = BulkRules.MoveWorkspaces(src.Workspaces);
        if (spaces.Count > 0)
        {
            menu.Add(MenuEntry.Sep());
            menu.Add(MenuEntry.Label(L10n.TaskBulkMoveToWorkspace));
            foreach (var w in spaces) menu.Add(new(w.Name, "folder-input", () => TaskActions.MoveToWorkspace(host, src, ids, w, s.After), Id: s.Prefix + "-to-workspace-" + w.Id));
        }
        return menu;
    }

    /// <summary>The toast after a bulk change across workspaces: what changed, then what was left alone (view only; no tag or team of that name in the task's
    /// workspace; anything else), with Undo for what changed.</summary>
    /// <remarks>The change goes on the Undo of the view it was made on: that view is read here, before the server answers (by then another page may be open,
    /// and the step would be on its Undo instead).</remarks>
    internal static async void Report(ShellHost? host, INotesSource src, System.Threading.Tasks.Task<BulkReport> work, string said, Action after, string? missingName = null, bool team = false)
    {
        var page = TaskActions.ShownPage?.Invoke();
        var r = await work;
        if (!r.Ok) { host?.Toast(r.Error!, true); after(); return; }
        var text = BulkRules.Said(said, r.Changed);
        if (r.ViewOnly > 0) text += " · " + L10n.TasksBulkSkippedViewOnly(r.ViewOnly);
        if (r.Missing > 0) text += " · " + (team ? L10n.TasksBulkTeamMissing(r.Missing, missingName ?? "") : L10n.WindowsTasksTagMissing(r.Missing, missingName ?? ""));
        if (r.Other > 0) text += " · " + L10n.WindowsTasksSkipped(r.Other);
        Action? back = null;
        if (r.Undo is { } undo && r.Again is { } again)
            back = TaskActions.Keep(host, src, page, () => undo(), async () =>
            {
                var next = await again();
                if (!next.Ok) return next.Error;
                undo = next.Undo ?? (() => System.Threading.Tasks.Task.FromResult<string?>(null));
                return null;
            });
        host?.Toast(text, r.Changed == 0 && r.Skipped > 0, back);
        after();
    }

    /// <summary>Tags for every picked task, by name (tasks across workspaces, design §4): one row per tag name of the selected workspaces, ticked when every picked
    /// task has it. A click adds that name's tag to each task in its own workspace (existing tags only: a workspace without one is counted), or takes it off each.</summary>
    private static void TagsMenu(OverlayHost o, ShellHost? host, INotesSource src, FrameworkElement anchor, List<string> ids, Action after, bool above = true)
    {
        var names = TasksAcrossRules.MergeByName(src.TaskTags().Select(x => (x.Id, x.Name, x.Color)));
        var own = ids.Select(id => (IReadOnlyList<string>)(src.GetTaskDetail(id)?.TagIds ?? Array.Empty<string>())).ToList();
        var items = new List<MenuEntry>();
        if (names.Count == 0) items.Add(new MenuEntry("No tags yet", Id: "pick-tag-none"));
        foreach (var (tag, all) in TasksAcrossRules.BulkTagRows(names, own))
        {
            var name = tag.Name; var add = !all;
            items.Add(new MenuEntry(name, "tag", () => Report(host, src, src.BulkTagAcross(ids, name, add), add ? "Tagged" : "Tag removed", after, name), Check: all, TileColor: tag.Color,
                Id: "pick-tag-" + tag.Ids[0]));
        }
        PopupMenu.Show(o, items, anchor, id: "menu-bulk-tags", width: 240, above: above);
    }

    /// <summary>Bulk Assign across workspaces: everyone in the picked tasks' workspaces; a person who is not in all of them is shown disabled, "Not in X" (design §4).
    /// With one workspace it is the usual people picker.</summary>
    private static async void AssignMenu(OverlayHost o, INotesSource src, FrameworkElement anchor, List<string> ids, Action<string?> pick, bool above = true)
    {
        var people = await src.AssignCandidates(ids);
        if (src.Workspaces.Count < 2 || people.All(p => p.MissingWorkspaceIds.Count == 0) && ids.Select(i => src.FindTask(i)?.WorkspaceName).Distinct().Count() <= 1)
        {
            TaskPickers.AssigneeMenu(o, src, anchor, null, pick, above: above);
            return;
        }
        var items = new List<MenuEntry> { new("Unassigned", "user-minus", () => pick(null), Id: "pick-assignee-none") };
        foreach (var p in people.OrderBy(p => p.MissingWorkspaceIds.Count > 0).ThenBy(p => p.Name, StringComparer.CurrentCultureIgnoreCase))
        {
            var notIn = TasksAcrossRules.NotIn(p, src.Workspaces);
            var id = p.Id;
            items.Add(new MenuEntry(p.Name.Length > 0 ? p.Name : p.Email, "user-round", notIn is null ? () => pick(id) : null, Id: "pick-assignee-" + id,
                DisabledWhy: notIn is null ? null : L10n.TasksBulkNotMember(notIn)));
        }
        PopupMenu.Show(o, items, anchor, id: "menu-bulk-assign", width: 260, above: above);
    }

    /// <summary>To Trash with Undo (task-model servers); older servers ask first and delete for good.</summary>
    private static void Delete(ShellHost? host, INotesSource src, List<string> ids, Action after)
    {
        if (host is null || ids.Count == 0) return;
        if (NoteTasks.Supported) { TaskActions.Delete(host, src, ids); after(); return; }
        Dialogs.Confirm(host.Overlay, $"Delete {ids.Count} task{(ids.Count == 1 ? "" : "s")}?", "Their subtasks go too. This can't be undone.", "Delete", true, () =>
        {
            src.BulkDeleteTasks(ids);
            host.Toast("Deleted " + ids.Count + " task" + (ids.Count == 1 ? "" : "s"));
            after();
            return System.Threading.Tasks.Task.FromResult<string?>(null);
        });
    }

    private static StackPanel Card(Func<string, Brush> B, UIElement row, string prefix, int n)
    {
        var bar = new Border { Background = B("BgElevated"), BorderBrush = B("BorderStrong"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Child = row };
        // the web's .bulk-bar shadow (--shadow-lg), as the app's other floating cards draw it; the same card on a page and on the Tasks lists
        try { bar.Shadow = new ThemeShadow(); bar.Translation = new System.Numerics.Vector3(0, 0, 32); } catch { }
        // the id sits on a StackPanel (a Border has no UI Automation peer)
        var tagged = new StackPanel { Children = { bar } };
        AutomationProperties.SetAutomationId(tagged, prefix + "-bar");
        AutomationProperties.SetName(tagged, "Selected tasks");
        AutomationProperties.SetItemStatus(tagged, "selected=" + n);
        return tagged;
    }

    /// <summary>The web's btn-ghost btn-sm: icon 15 and a label (no label: an icon button, named by <paramref name="name"/>).</summary>
    private static Button Btn(Func<string, Brush> B, string icon, string? label, string id, Action<Button> click, bool danger = false, string? name = null)
    {
        var fg = danger ? B("Danger") : B("Text2");
        var content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        content.Children.Add(new Icon(icon, label is null ? 16 : 15, fg) { VerticalAlignment = VerticalAlignment.Center });
        if (label is not null) content.Children.Add(Ui.Text(label, 13, fg, 500).With(t => t.VerticalAlignment = VerticalAlignment.Center));
        var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 30, Padding = new Thickness(label is null ? 7 : 10, 0, label is null ? 7 : 10, 0), CornerRadius = new CornerRadius(8), Content = content };
        AutomationProperties.SetAutomationId(b, id);
        AutomationProperties.SetName(b, name ?? label ?? id);
        if (label is null && name is not null) ToolTipService.SetToolTip(b, name);
        b.Click += (_, _) => click(b);
        return b;
    }

    private static Button Small(Func<string, Brush> B, string label, string id, Action click)
    {
        var b = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 28, Padding = new Thickness(9, 0, 9, 0), CornerRadius = new CornerRadius(8), Content = Ui.Text(label, 13, B("Text2"), 500) };
        AutomationProperties.SetAutomationId(b, id);
        AutomationProperties.SetName(b, label);
        b.Click += (_, _) => click();
        return b;
    }

    /// <summary>"Select tasks" mode: the web's primary Done (End selecting, Esc); otherwise an x that clears the picks.</summary>
    private static Button DoneButton(Func<string, Brush> B, TaskBulkSpec s)
    {
        if (!s.Sticky)
        {
            var x = Btn(B, "x", null, s.Prefix + "-done", _ => s.End(), name: "Clear selection");
            ToolTipService.SetToolTip(x, "Clear selection (Esc)");
            return x;
        }
        var b = new Button
        {
            Style = Ui.Style("SolidButtonStyle"), Height = 30, Padding = new Thickness(12, 0, 12, 0), CornerRadius = new CornerRadius(8), Margin = new Thickness(4, 0, 0, 0),
            Background = B("AccentSolid"), Content = Ui.Text(L10n.TaskSelectDone, 13, B("TextOnAccent"), 600), VerticalAlignment = VerticalAlignment.Center,
        };
        AutomationProperties.SetAutomationId(b, s.Prefix + "-done");
        AutomationProperties.SetName(b, L10n.TaskSelectDoneSelecting);
        ToolTipService.SetToolTip(b, L10n.TaskSelectEndTitle);
        b.Click += (_, _) => s.End();
        return b;
    }
}

/// <summary>Holds the same bar in several widths and shows the first that fits the width on offer (the last when none does): the XAML twin of SwiftUI's ViewThatFits.
/// <see cref="Picked"/> hears which one is on show.</summary>
internal sealed class FitPanel : Panel
{
    private readonly Dictionary<UIElement, double> _wide = new();
    private int _pick = -1;
    public Action<int>? Picked { get; set; }

    protected override global::Windows.Foundation.Size MeasureOverride(global::Windows.Foundation.Size avail)
    {
        // every variant's natural width is learned once (while it is visible), then only the picked one stays visible
        foreach (var c in Children)
        {
            if (_wide.ContainsKey(c)) continue;
            c.Visibility = Visibility.Visible;
            c.Measure(new global::Windows.Foundation.Size(double.PositiveInfinity, avail.Height));
            _wide[c] = c.DesiredSize.Width;
        }
        var pick = Children.Count - 1;
        for (var i = 0; i < Children.Count; i++) if (_wide[Children[i]] <= avail.Width) { pick = i; break; }
        for (var i = 0; i < Children.Count; i++) Children[i].Visibility = i == pick ? Visibility.Visible : Visibility.Collapsed;
        var size = new global::Windows.Foundation.Size();
        if (pick >= 0)
        {
            Children[pick].Measure(new global::Windows.Foundation.Size(double.PositiveInfinity, avail.Height));
            size = Children[pick].DesiredSize;
        }
        if (pick != _pick) { _pick = pick; var p = pick; DispatcherQueue.TryEnqueue(() => Picked?.Invoke(p)); }
        return size;
    }

    protected override global::Windows.Foundation.Size ArrangeOverride(global::Windows.Foundation.Size final)
    {
        if (_pick >= 0 && _pick < Children.Count) Children[_pick].Arrange(new global::Windows.Foundation.Rect(0, 0, Children[_pick].DesiredSize.Width, final.Height));
        return final;
    }
}
