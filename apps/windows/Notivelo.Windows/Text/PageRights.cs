using N = Notivelo.Native;

namespace Notivelo.Windows.Text;

/// <summary>Who may edit a page: the server's answer (the web's canEdit), worked out on the device.</summary>
internal static class PageRights
{
    /// <summary>A page in the Trash is read-only. A page you reach through its notebook goes by that notebook and its workspace, whatever a share says;
    /// only a page you have no notebook for goes by the share (null: none).</summary>
    public static bool CanEdit(bool trashed, bool inTree, bool notebookEditable, bool? shareCanEdit) =>
        !trashed && (inTree ? notebookEditable : shareCanEdit == true);
}

/// <summary>Which tasks the lists, counts and the calendar are made of.</summary>
internal static class ListedTasks
{
    /// <summary>The tasks of the chosen workspaces (none chosen: all). A task on a locked page is listed too, as on the web: the core has already
    /// put "Locked task" in place of its title and taken its notes and tags out.</summary>
    public static IEnumerable<N.Task> Of(IEnumerable<N.Task> tasks, bool subtasks, IReadOnlyCollection<string> workspaces) =>
        tasks.Where(t => (t.ParentId is null || subtasks) && (workspaces.Count == 0 || workspaces.Contains(t.WorkspaceId)));
}
