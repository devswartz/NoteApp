namespace Notivelo.Windows.Data;

// Unified workspaces (phase 5, docs/design/unified-workspaces-native-api.md): no workspace switching. The tree shows every workspace's notebooks under a
// header per workspace, tasks and search run across workspaces with workspace chips, notebooks are shared by grants (a person, a Team or everyone in the
// workspace, as View / Edit / Manage), new notebooks are private to their creator and new standalone tasks are seen by creator + assignee unless widened.

/// <summary>A notebook grant's role, and your effective role on a notebook (core <c>GrantRole</c>).</summary>
public enum GrantLevel { View, Edit, Manage }

/// <summary>Who a grant is to (core <c>GrantPrincipalKind</c>); Workspace is "Everyone in …" (its id is the workspace id).</summary>
public enum GrantKind { User, Team, Workspace }

/// <summary>Who sees a standalone task (core <c>TaskAudience</c>): Private = creator + assignee (the default), Team = the task's Team (and subteams), Workspace = everyone.</summary>
public enum TaskAudienceKind { Private, Team, Workspace }

/// <summary>A notebook an owner/admin can't open: its name and owner only, never its content (core <c>OtherNotebook</c>).</summary>
public sealed record OtherNotebookInfo(string Id, string WorkspaceId, string Name, string ColorHex, string? OwnerName);

/// <summary>One workspace of the notebook dropdown: its header, the notebooks you can open and (owners/admins) the ones you can't.</summary>
public sealed record WorkspaceGroup(string Id, string Name, string Role, bool IsDefault, IReadOnlyList<Notebook> Notebooks, IReadOnlyList<OtherNotebookInfo> Others);

/// <summary>One row of the Share dialog. <see cref="Detail"/> is the email, "Team · n people" or "Every member, including people who join later".</summary>
public sealed record GrantInfo(GrantKind Kind, string PrincipalId, GrantLevel Role, string Name, string? Detail = null);

public sealed record NotebookGrantsInfo(string NotebookId, string WorkspaceId, string CreatedBy, IReadOnlyList<GrantInfo> Grants);

/// <summary>Who can be picked in the Share dialog: the workspace's people and Teams.</summary>
public sealed record ShareCandidatesInfo(string WorkspaceId, string WorkspaceName, IReadOnlyList<MemberInfo> People, IReadOnlyList<TeamDetail> Teams);

/// <summary>Settings › Workspaces › Notebooks (owners/admins): every notebook of the workspace with its owner and grants, never content.</summary>
public sealed record AdminNotebookInfo(string Id, string Name, string ColorHex, string CreatedBy, string? OwnerName, bool Mine, bool InTrash, IReadOnlyList<GrantInfo> Grants);

public static class UnifiedRules
{
    public static string RoleLabel(GrantLevel r) => r switch { GrantLevel.View => "View", GrantLevel.Edit => "Edit", _ => "Manage" };
    public static readonly GrantLevel[] Roles = { GrantLevel.View, GrantLevel.Edit, GrantLevel.Manage };

    public static string AudienceLabel(TaskAudienceKind a) => a switch
    {
        TaskAudienceKind.Team => "Team",
        TaskAudienceKind.Workspace => "Everyone",
        _ => "Only me + assignee",
    };

    /// <summary>The words under an audience choice.</summary>
    public static string AudienceHelp(TaskAudienceKind a, string? teamName, string? workspaceName) => a switch
    {
        TaskAudienceKind.Team => teamName is null ? "Pick a Team: its members (and its subteams') see the task." : $"{teamName} (and its subteams) see the task.",
        TaskAudienceKind.Workspace => $"Everyone in {workspaceName ?? "the workspace"} sees the task.",
        _ => "Only you and the person it's assigned to see it.",
    };

    /// <summary>Where a new standalone task lands: the single workspace chip that is on, else the default workspace, else the first.</summary>
    public static string? TaskWorkspace(IReadOnlyList<string> chips, string? defaultWs, IReadOnlyList<WorkspaceInfo> all) =>
        chips.Count == 1 ? chips[0] : defaultWs is not null && all.Any(w => w.Id == defaultWs) ? defaultWs : all.FirstOrDefault()?.Id;

    /// <summary>The small workspace label on task rows and search hits: only when more than one workspace can show.</summary>
    public static bool ShowWorkspaceLabel(int workspaceCount, IReadOnlyList<string> chips) => workspaceCount > 1 && chips.Count != 1;

    /// <summary>"Team · 2 people".</summary>
    public static string TeamDetail(int people) => "Team · " + (people == 1 ? "1 person" : $"{people} people");
    public const string EveryoneDetail = "Every member, including people who join later";

    /// <summary>A grant change the server refused, as a sentence.</summary>
    public static string? GrantError(string? code) => code switch
    {
        "last_manager" => "Someone must keep Manage on this notebook.",
        "has_locked_page" => "This notebook has a locked page, so it can't be shared.",
        "not_manager" => "Only people with Manage can change who has access.",
        "unified_required" => "Sharing with a Team needs a newer server.",
        "has_manager" => "Someone can still manage this notebook: ask them for access.",
        _ => null,
    };

    /// <summary>Workspace "role · n notebooks" on the Workspaces list.</summary>
    public static string WorkspaceLine(string role, int notebooks) =>
        (role.Length > 0 ? char.ToUpperInvariant(role[0]) + role[1..] : "Member") + " · " + (notebooks == 1 ? "1 notebook" : $"{notebooks} notebooks");
}
