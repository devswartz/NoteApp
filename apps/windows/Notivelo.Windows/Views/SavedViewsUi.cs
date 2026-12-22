using Microsoft.UI.Xaml;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>The menus and forms of saved task views (Apple's SavedViewsMenu / SavedViewDialog, the web's savedViews.ts): the Tasks ribbon's Saved views menu, a view's row menu
/// in the sidebar, and the name forms. Tasks across workspaces (design §2.4, §5): a view belongs to the user, above workspaces; it keeps the filters, sort and group of
/// All tasks, the workspaces on screen and list | calendar. Shared views belong to one workspace and are listed under "Shared in X" while that workspace is in the
/// filter. Every call goes through the source, off the UI thread, and an error is shown as a toast.</summary>
internal static class SavedViewsUi
{
    private static string? Me(ShellHost h) => h.Source.UserId;

    /// <summary>"Save view…": a name form (<paramref name="initial"/>, else a free "My view"); the view is made with the conditions of <paramref name="state"/> (and its
    /// list | calendar), opening on <paramref name="baseKey"/>, over the workspaces on screen, and <paramref name="saved"/> gets its id (the view is then the one open).</summary>
    public static void Save(ShellHost h, TaskViewState state, string baseKey, string? initial = null, Action<string>? saved = null, IReadOnlyList<string>? order = null)
    {
        if (!h.Source.CanSaveViews) { h.Toast("Saved views aren't available here.", true); return; }
        var first = initial ?? SavedViewRules.FreeName(h.Source.SavedViews, "My view");
        Dialogs.Prompt(h.Overlay, "Save view", "Name", first, "Save", async name =>
        {
            var scope = TasksAcrossRules.ScopeOf(h.Source.TaskWorkspaceFilter, h.Source.Workspaces);
            var r = await h.Source.CreateSavedViewIn(name, SavedViewRules.ToSaveJson(state, order, baseKey), scope, state.Calendar, state.CalendarWeek ? "week" : "month");
            if (!r.Ok) return r.Error;
            h.Toast("View saved");
            if (r.Value is { } made) saved?.Invoke(made.Id);
            return null;
        });
    }

    public static void Rename(ShellHost h, SavedView v) =>
        Dialogs.Prompt(h.Overlay, "Rename view", "Name", v.Name, "Rename", async name =>
        {
            var err = await h.Source.ChangeSavedView(v.Id, new SavedViewChange(Name: name));
            if (err is null) h.Toast("View renamed");
            return err;
        });

    public static void Delete(ShellHost h, SavedView v) =>
        Dialogs.Confirm(h.Overlay, "Delete view?", $"“{v.Name}” is deleted for " + (v.Shared ? "everyone it is shared with. The tasks stay." : "you. The tasks stay."), "Delete", true, async () =>
        {
            var err = await h.Source.DeleteSavedView(v.Id);
            if (err is null) h.Toast("View deleted");
            return err;
        });

    private static async void Change(ShellHost h, SavedView v, SavedViewChange change, string done)
    {
        var err = await h.Source.ChangeSavedView(v.Id, change);
        h.Toast(err ?? done, err is not null);
    }

    /// <summary>The workspaces a personal view may be shared in: those of its scope where the user is an owner or admin.</summary>
    private static IReadOnlyList<WorkspaceInfo> ShareTargets(ShellHost h, SavedView v)
    {
        var all = h.Source.Workspaces;
        var scope = v.WorkspaceIds is { Count: > 0 } picks ? all.Where(w => picks.Contains(w.Id)).ToList() : all.ToList();
        return scope.Where(w => w.Role is "owner" or "admin").ToList();
    }

    /// <summary>Share a personal view in one workspace: it then covers that workspace only, so a view over several asks first ("Sharing limits this view to X").</summary>
    private static void ShareIn(ShellHost h, SavedView v, WorkspaceInfo w)
    {
        var wide = v.WorkspaceIds is not { Count: 1 } && h.Source.Workspaces.Count > 1;
        if (!wide) { Change(h, v, new SavedViewChange(ShareIn: w.Id), L10n.TasksViewsSharedIn(w.Name)); return; }
        Dialogs.Confirm(h.Overlay, L10n.WindowsTasksShareIn(w.Name), L10n.TasksViewsShareNarrows(w.Name), "Share", false, async () =>
        {
            var err = await h.Source.ChangeSavedView(v.Id, new SavedViewChange(ShareIn: w.Id));
            if (err is null) h.Toast(L10n.TasksViewsSharedIn(w.Name));
            return err;
        });
    }

    /// <summary>The row menu of a saved view: open, rename, update to what is on screen, share in a workspace (or make it yours only), delete. <paramref name="current"/> is the
    /// conditions on screen, for All tasks and for the view this one opens on (null: another view), <paramref name="on"/>.</summary>
    public static void RowMenu(ShellHost h, FrameworkElement anchor, SavedView v, TaskViewState? current, TaskViewKind on)
    {
        var src = h.Source;
        var canChange = TasksAcrossRules.CanChange(v, src.UserId, src.RoleIn);
        var items = new List<MenuEntry> { new("Open", "list-checks", () => h.OpenSavedView(v), Id: "menu-view-open") };
        if (canChange) items.Add(new("Rename…", "pencil", () => Rename(h, v), Id: "menu-view-rename"));
        if (canChange && current is not null)
        {
            var scope = v.SharedWorkspaceId is null ? TasksAcrossRules.ScopeOf(src.TaskWorkspaceFilter, src.Workspaces) : null;
            var differs = !SavedViewRules.Same(current, v.QueryJson) || TasksAcrossRules.PresentationDiffers(v, current.Calendar, current.CalendarWeek)
                || TasksAcrossRules.ScopeDiffers(v, src.TaskWorkspaceFilter, src.Workspaces);
            if (differs)
                items.Add(new("Update to the filters on screen", "rotate-cw", () => Change(h, v, new SavedViewChange(QueryJson: SavedViewRules.ToSaveJson(current, null, SavedViewRules.BaseOf(v.QueryJson) == on ? SavedViewRules.BaseKeyOf(v.QueryJson) : SavedViewRules.BaseKey(on)), WorkspaceIds: scope,
                    Calendar: current.Calendar, CalendarMode: current.CalendarWeek ? "week" : "month"), "View updated"), Id: "menu-view-update"));
        }
        if (v.Shared)
        {
            if (v.OwnerId == src.UserId) items.Add(new("Only me", "user", () => Change(h, v, new SavedViewChange(Unshare: true), "Only you see this view"), Id: "menu-view-share"));
        }
        else
        {
            var targets = ShareTargets(h, v);
            if (targets.Count == 1) items.Add(new(L10n.WindowsTasksShareIn(targets[0].Name), "users-round", () => ShareIn(h, v, targets[0]), Id: "menu-view-share"));
            else if (targets.Count > 1)
            {
                items.Add(MenuEntry.Label("Share"));
                foreach (var w in targets) { var ws = w; items.Add(new(L10n.WindowsTasksShareIn(ws.Name), "users-round", () => ShareIn(h, v, ws), Id: "menu-view-share-" + PopupMenu.Slug(ws.Name))); }
            }
        }
        if (canChange)
        {
            items.Add(MenuEntry.Sep());
            items.Add(new("Delete view…", "trash", () => Delete(h, v), Danger: true, Id: "menu-view-delete"));
        }
        PopupMenu.Show(h.Overlay, items, anchor, endAlign: true, id: "menu-view");
    }

    /// <summary>The Tasks ribbon's Saved views menu: "My views", then "Shared in X" for the workspaces in the filter (a tick on the one on screen), then New view and Save view.</summary>
    public static void RibbonMenu(ShellHost h, FrameworkElement anchor, TaskViewState? current, bool onAll, SavedView? open = null, Action? saveAs = null)
    {
        h.Source.LoadSavedViews();
        var items = new List<MenuEntry>();
        var src = h.Source;
        var sections = TasksAcrossRules.Sections(src.SavedViews, src.TaskWorkspaceFilter, src.Workspaces, Me(h));
        var all = sections.SelectMany(x => x.Views).ToList();
        var now = open ?? (current is null || !onAll ? null : SavedViewRules.Matching(all, current));
        if (all.Count == 0) items.Add(new("No saved views yet", Id: "menu-views-none"));
        foreach (var sec in sections)
        {
            if (sec.Views.Count == 0) continue;
            items.Add(MenuEntry.Label(sec.WorkspaceId is null ? L10n.TasksViewsMine : L10n.TasksViewsSharedIn(sec.WorkspaceName)));
            foreach (var v in sec.Views)
                items.Add(new(v.Name, v.Shared ? "users-round" : v.Calendar ? "calendar-days" : "bookmark", () => h.OpenSavedView(v), Check: now?.Id == v.Id, Id: "menu-view-" + v.Id));
        }
        items.Add(MenuEntry.Sep());
        items.Add(new("New view", "plus", () => h.NewTasksView(), Id: "menu-views-new"));
        if (onAll && current is not null && !current.IsDefaultFor(TaskViewKind.All)) items.Add(new("Save the filters as a view…", "bookmark-plus", () => { if (saveAs is not null) saveAs(); else Save(h, current, "all"); }, Id: "menu-views-save"));
        PopupMenu.Show(h.Overlay, items, anchor, id: "menu-saved-views", width: 260);
    }
}
