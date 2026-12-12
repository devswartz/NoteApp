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

/// <summary>The one bulk bar for picked tasks (the web's NoteBulkBar.tsx), shared by a page's select mode and the Tasks lists: with nothing picked in "Select tasks"
/// mode "Click tasks to select them" + Select all + Done; then "N tasks" + All, Complete/Reopen, Due, Assign, Priority, Tags, Move…, Cut, Copy, ⋯ (Copy link,
/// Break free from page), Delete and Done. Each change is one request with one Undo where the source has one. The menus open above their buttons (the bar sits at
/// the bottom edge) and reuse the task pickers.</summary>
internal static class TaskBulkBar
{
    /// <summary>The bar's card. <paramref name="buttons"/> hears the Due and Assign buttons ("due", "assign"), for the lists' D and A keys.</summary>
    public static StackPanel Build(ShellHost? host, INotesSource src, Func<string, Brush> B, TaskBulkSpec s, Action<string, Button>? buttons = null)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, Padding = new Thickness(8, 6, 8, 6) };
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
            row.Children.Add(hint);
            row.Children.Add(Small(B, L10n.TaskSelectSelectAll, s.Prefix + "-all", s.SelectAll));
            row.Children.Add(DoneButton(B, s));
            return Card(B, row, s.Prefix, 0);
        }

        var count = Ui.Text(BulkRules.Count(n), 13, B("Text"), 600);
        count.Margin = new Thickness(8, 0, 4, 0); count.VerticalAlignment = VerticalAlignment.Center;
        AutomationProperties.SetAutomationId(count, s.Prefix + "-count");
        AutomationProperties.SetName(count, BulkRules.Count(n));
        AutomationProperties.SetItemStatus(count, "count=" + n);
        row.Children.Add(count);
        if (s.Sticky && s.Selectable > n) row.Children.Add(Small(B, L10n.TaskSelectAll, s.Prefix + "-all", s.SelectAll));

        var items = ids.Select(src.FindTask).Where(t => t is not null).Select(t => t!).ToList();
        var allDone = BulkRules.AllDone(items);
        var on = NoteTasks.Supported;
        var o = host?.Overlay;

        // one change on every picked task, a toast with Undo, then the picks are let go (the mode stays)
        void Patch(TaskPatch patch, string said)
        {
            var was = src.BulkUpdateTasks(ids, patch);
            host?.Toast(BulkRules.Said(said, n), false, was.Count == 0 ? null : () => { foreach (var (id, undo) in was) src.UpdateTask(id, undo); });
            s.After();
        }

        if (s.CanEdit)
        {
            row.Children.Add(Btn(B, allDone ? "rotate-ccw" : "circle-check", allDone ? "Reopen" : "Complete", s.Prefix + "-complete", _ =>
            {
                if (on) { TaskActions.Complete(host, src, ids, !allDone); s.After(); }
                else Patch(new TaskPatch(Done: !allDone), allDone ? "Reopened" : "Completed");
            }));
            var due = Btn(B, "calendar-days", "Due", s.Prefix + "-due", b =>
            {
                if (o is not null) TaskPickers.DueMenu(o, b, null, day => Patch(day is null ? new TaskPatch(ClearDue: true) : new TaskPatch(DueDate: day), "Rescheduled"), above: true);
            });
            buttons?.Invoke("due", due);
            row.Children.Add(due);
            var assign = Btn(B, "user-round", "Assign", s.Prefix + "-assign", b =>
            {
                if (o is not null) TaskPickers.AssigneeMenu(o, src, b, null, who => Patch(who is null ? new TaskPatch(ClearAssignee: true) : new TaskPatch(AssigneeId: who), "Reassigned"), above: true);
            });
            buttons?.Invoke("assign", assign);
            row.Children.Add(assign);
            row.Children.Add(Btn(B, "flag", "Priority", s.Prefix + "-priority", b =>
            {
                if (o is not null) TaskPickers.PriorityMenu(o, b, 0, p => Patch(new TaskPatch(Priority: p), "Priority set"), above: true);
            }));
            row.Children.Add(Btn(B, "tag", "Tags", s.Prefix + "-tags", b => { if (o is not null) TagsMenu(o, src, b, ids); }));
            if (on)
            {
                row.Children.Add(Btn(B, "folder-input", "Move…", s.Prefix + "-move", _ => TaskActions.MoveTo(host, src, ids, s.After)));
                row.Children.Add(Btn(B, "scissors", "Cut", s.Prefix + "-cut", _ => { TaskClipboard.Clip(src, N.TaskClipOp.Cut, ids, s.Page); s.After(); }));
            }
        }
        if (on)
        {
            row.Children.Add(Btn(B, "copy", "Copy", s.Prefix + "-copy", _ => { TaskClipboard.Clip(src, N.TaskClipOp.Copy, ids, s.Page); s.After(); }));
            var onPage = items.Where(t => t.PageId is not null).Select(t => t.Id).ToList();
            var more = Btn(B, "ellipsis", null, s.Prefix + "-more", b =>
            {
                if (o is null) return;
                var menu = new List<MenuEntry>
                {
                    new(n == 1 ? "Copy link" : "Copy links", "link-2", () =>
                    {
                        if (TaskClipboard.Clip(src, N.TaskClipOp.Link, ids, s.Page)) host?.Toast(n == 1 ? "Link copied: paste it into a note" : "Links copied: paste them into a note");
                        s.After();
                    }, Id: s.Prefix + "-copy-link"),
                };
                if (s.CanEdit && onPage.Count > 0) menu.Add(new("Break free from page", "link-2-off", () => { TaskActions.Detach(host, src, onPage); s.After(); }, Id: s.Prefix + "-break-free"));
                PopupMenu.Show(o, menu, b, id: s.Prefix + "-more-menu", width: 230, above: true);
            }, name: "More");
            row.Children.Add(more);
        }
        if (s.CanEdit) row.Children.Add(Btn(B, "trash", "Delete", s.Prefix + "-delete", _ => Delete(host, src, ids, s.After), danger: true));
        row.Children.Add(DoneButton(B, s));
        return Card(B, row, s.Prefix, n);
    }

    /// <summary>Tags for every picked task: the tags they all have start ticked; ticking adds that tag to each, unticking takes it off each (other tags stay).</summary>
    private static void TagsMenu(OverlayHost o, INotesSource src, FrameworkElement anchor, List<string> ids)
    {
        var own = ids.ToDictionary(id => id, id => (IReadOnlyList<string>)(src.GetTaskDetail(id)?.TagIds ?? Array.Empty<string>()));
        var shown = BulkRules.CommonTags(own.Values.ToList());
        TaskPickers.TagsMenu(o, src, anchor, shown, now =>
        {
            var added = now.Except(shown).ToList();
            var removed = shown.Except(now).ToList();
            shown = now.ToList();
            foreach (var id in ids)
            {
                var next = BulkRules.ChangeTags(own[id], added, removed);
                own[id] = next;
                src.UpdateTask(id, new TaskPatch(TagIds: next));
            }
        }, above: true);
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

    private static StackPanel Card(Func<string, Brush> B, StackPanel row, string prefix, int n)
    {
        var bar = new Border { Background = B("BgElevated"), BorderBrush = B("BorderStrong"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Child = row };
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
        AutomationProperties.SetName(b, label ?? name ?? id);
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
