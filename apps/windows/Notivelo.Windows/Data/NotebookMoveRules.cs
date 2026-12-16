namespace Notivelo.Windows.Data;

/// <summary>What moving a notebook to another workspace changes (core <c>NotebookWorkspaceMove</c>; on a dry run, what it would change).</summary>
public sealed record NotebookMovePlan(IReadOnlyList<string> RemovedAccess, IReadOnlyList<string> TeamsRemovedFromSharing, IReadOnlyList<(string Title, string Name)> Unassigned,
    IReadOnlyList<string> DroppedTags, uint TaskTeamsRemoved, bool SharedWithWorkspace, uint MovedTasks);

/// <summary>"Move to workspace…" on a notebook, and dragging a notebook onto a workspace group in the notebook dropdown (Apple's MoveNotebookWorkspace.swift; the web's
/// MoveNotebookDialog). Pure, so the unit tests cover it.</summary>
public static class NotebookMoveRules
{
    /// <summary>Workspaces a notebook could move into: your others where you can add notebooks (member or above).</summary>
    public static IReadOnlyList<WorkspaceInfo> Targets(IEnumerable<WorkspaceInfo> workspaces, string? from) =>
        workspaces.Where(w => w.Id != from && w.Role != "viewer").ToList();

    /// <summary>Whether a dragged notebook may land on a workspace group: you Manage it, it is another workspace, and you are member or above there. Dropping on its own
    /// workspace does nothing.</summary>
    public static bool CanDrop(bool manages, string? from, string onto, IEnumerable<WorkspaceInfo> workspaces) =>
        manages && Targets(workspaces, from).Any(w => w.Id == onto);

    /// <summary>The notebook menu's entry: Manage on it and another workspace to go to.</summary>
    public static bool CanMove(bool manages, string? from, IEnumerable<WorkspaceInfo> workspaces) => manages && Targets(workspaces, from).Count > 0;
}
