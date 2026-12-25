using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>"Move to workspace…" on a notebook's menu, and the confirm step after a notebook is dropped on a workspace group in the notebook dropdown (Apple's
/// MoveNotebookWorkspace.swift, the web's MoveNotebookDialog): pick another of your workspaces (skipped on a drop), see what the move changes (a dry run: people who lose
/// access, teams removed, tasks unassigned, tags dropped), confirm. Nothing moves before "Move notebook". Esc closes it.</summary>
internal static class MoveNotebookDialog
{
    public static void Show(ShellHost h, string notebookId, string name, string? dropOnto = null)
    {
        var o = h.Overlay; var src = h.Source;
        Brush B(string k) => PageDialogs.Br(o, k);
        var from = src.WorkspaceOfNotebook(notebookId);
        var fromName = src.Workspaces.FirstOrDefault(w => w.Id == from)?.Name;
        var targets = NotebookMoveRules.Targets(src.Workspaces, from);
        var panel = PageDialogs.Named("move-notebook-dialog", L10n.MoveNotebookTitle(name));
        OverlayHost.Layer? layer = null;
        var busy = false;
        string? lastError = null;

        async void Pick(WorkspaceInfo w)
        {
            if (busy) return;
            busy = true; lastError = null;
            var r = await src.MoveNotebookToWorkspace(notebookId, w.Id, true);   // the dry run
            busy = false;
            if (r.Ok && r.Value is { } plan) Confirm(w, plan); else { lastError = r.Error; Picker(); }
        }

        void Picker()
        {
            panel.Children.Clear();
            panel.Children.Add(PageDialogs.Header(o, L10n.MoveNotebookTitle(name), null, () => layer?.Close(), "move-notebook-x"));
            if (from is not null && fromName is not null)
                panel.Children.Add(PageDialogs.Wrap(Ui.Text(L10n.MoveNotebookNowIn + " " + fromName, 12.5, B("TextMuted"))));
            panel.Children.Add(Ui.Text(L10n.MoveNotebookMoveTo, 11.5, B("TextMuted"), 600));
            var list = new StackPanel { Spacing = 1 };
            foreach (var w in targets)
            {
                var ws = w;
                var row = new Button { Style = Ui.Style("GhostButtonStyle"), Height = 34, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left, Content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Children = { WorkspaceIcons.Tile(src, ws.Id, 18, B), Ui.Text(ws.Name, 14, B("Text")) } } };
                AutomationProperties.SetAutomationId(row, "move-notebook-to-" + PopupMenu.Slug(ws.Name));
                AutomationProperties.SetName(row, ws.Name);
                row.Click += (_, _) => Pick(ws);
                list.Children.Add(row);
            }
            if (targets.Count == 0) list.Children.Add(PageDialogs.Note(o, L10n.MoveNotebookNoTargets));
            panel.Children.Add(new ScrollViewer { MaxHeight = 320, Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
            if (lastError is not null) panel.Children.Add(PageDialogs.Note(o, lastError, true, "move-notebook-error"));
        }

        void Confirm(WorkspaceInfo to, NotebookMovePlan plan)
        {
            panel.Children.Clear();
            panel.Children.Add(PageDialogs.Header(o, L10n.MoveNotebookConfirmTitle(name, to.Name), NotebookMoveText.WhatMoves(plan), () => layer?.Close(), "move-notebook-x"));
            var items = NotebookMoveText.Effects(plan, to.Name, fromName);
            var list = new StackPanel { Spacing = 6 };
            AutomationProperties.SetAutomationId(list, "move-notebook-effects");
            if (items.Count == 0) list.Children.Add(PageDialogs.Note(o, L10n.MoveNotebookNoEffects));
            foreach (var (strong, text) in items)
            {
                var t = new TextBlock { TextWrapping = TextWrapping.Wrap, FontSize = 13.5, Foreground = B("Text") };
                t.Inlines.Add(new Microsoft.UI.Xaml.Documents.Run { Text = "• " + (strong is null ? "" : strong + " "), FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
                t.Inlines.Add(new Microsoft.UI.Xaml.Documents.Run { Text = text });
                list.Children.Add(t);
            }
            panel.Children.Add(list);
            var error = PageDialogs.Note(o, "", true, "move-notebook-error");
            error.Visibility = Visibility.Collapsed;
            panel.Children.Add(error);
            var back = Dialogs.Btn(o, L10n.MoveNotebookBack, false, id: "move-notebook-back");
            var ok = Dialogs.Btn(o, L10n.MoveNotebookConfirm, true, id: "move-notebook-confirm");
            back.Click += (_, _) => { if (dropOnto is not null) layer?.Close(); else Picker(); };
            ok.Click += async (_, _) =>
            {
                if (busy) return;
                busy = true; ok.IsEnabled = back.IsEnabled = false;
                var r = await src.MoveNotebookToWorkspace(notebookId, to.Id, false);
                busy = false; ok.IsEnabled = back.IsEnabled = true;
                if (!r.Ok) { error.Text = r.Error ?? ""; error.Visibility = Visibility.Visible; return; }
                layer?.Close();
                h.Toast(NotebookMoveText.Moved(name, to.Name, r.Value?.RemovedAccess.Count ?? 0));
            };
            panel.Children.Add(PageDialogs.Foot(back, ok));
        }

        layer = PageDialogs.Open(o, 400, panel, 100);
        if (dropOnto is not null)
        {
            // dropped on a group: straight to the dry run and the confirm step (never a move without it)
            if (targets.FirstOrDefault(w => w.Id == dropOnto) is { } w) { panel.Children.Add(Ui.Text("…", 13.5, B("TextMuted"))); Pick(w); }
            else layer.Close();
        }
        else Picker();
    }
}

/// <summary>The words of the confirm step (Apple's effects(), in its order).</summary>
internal static class NotebookMoveText
{
    public static IReadOnlyList<(string? Strong, string Text)> Effects(NotebookMovePlan plan, string to, string? from)
    {
        var o = new List<(string? Strong, string Text)>();
        if (plan.RemovedAccess.Count > 0)
        {
            var people = string.Join(", ", plan.RemovedAccess);
            o.Add((L10n.MoveNotebookLosingAccess, plan.RemovedAccess.Count == 1 ? L10n.MoveNotebookNotInOne(people, to) : L10n.MoveNotebookNotIn(people, to)));
        }
        if (plan.TeamsRemovedFromSharing.Count > 0)
            o.Add((L10n.MoveNotebookTeamsRemoved, L10n.MoveNotebookTeamsStay(string.Join(", ", plan.TeamsRemovedFromSharing), from ?? L10n.MoveNotebookOldWorkspace)));
        if (plan.SharedWithWorkspace) o.Add((null, L10n.MoveNotebookSharedWithWorkspace(to)));
        if (plan.Unassigned.Count > 0)
        {
            var n = plan.Unassigned.Count;
            var list = string.Join(", ", plan.Unassigned.Take(5).Select(u => $"“{(u.Title.Length == 0 ? L10n.MoveNotebookUntitled : u.Title)}” ({u.Name})"));
            o.Add((n == 1 ? L10n.MoveNotebookUnassignedOne : L10n.MoveNotebookUnassigned(n), list + (n > 5 ? L10n.MoveNotebookAndMore(n - 5) : "")));
        }
        if (plan.DroppedTags.Count > 0) o.Add((L10n.MoveNotebookTagsRemoved, L10n.MoveNotebookTagsRemovedWhy(to, string.Join(", ", plan.DroppedTags))));
        if (plan.TaskTeamsRemoved > 0) o.Add((null, plan.TaskTeamsRemoved == 1 ? L10n.MoveNotebookTaskTeamOne : L10n.MoveNotebookTaskTeam(plan.TaskTeamsRemoved)));
        return o;
    }

    public static string WhatMoves(NotebookMovePlan plan) =>
        plan.MovedTasks == 1 ? L10n.MoveNotebookWhatMovesOne : plan.MovedTasks > 0 ? L10n.MoveNotebookWhatMovesTasks(plan.MovedTasks) : L10n.MoveNotebookWhatMoves;

    public static string Moved(string name, string to, int lost) =>
        lost == 0 ? L10n.MoveNotebookMoved(name, to) : lost == 1 ? L10n.MoveNotebookMovedLostOne(name, to) : L10n.MoveNotebookMovedLost(name, to, lost);
}
