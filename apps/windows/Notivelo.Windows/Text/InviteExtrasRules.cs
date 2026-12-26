namespace Notivelo.Windows.Text;

/// <summary>A Team or a notebook an invite can carry: its id and name.</summary>
public sealed record InviteChoice(string Id, string Name);

/// <summary>What an invite to a workspace can carry besides the role (core <c>invite_extras</c>): the workspace's Teams and the notebooks the inviter manages.
/// Both empty: the pickers are not shown (an older server, or members managed by the identity core).</summary>
public sealed record InviteExtrasInfo(IReadOnlyList<InviteChoice> Teams, IReadOnlyList<InviteChoice> Notebooks)
{
    public static readonly InviteExtrasInfo None = new(Array.Empty<InviteChoice>(), Array.Empty<InviteChoice>());
}

/// <summary>A notebook to give on joining, with the access: "view", "edit" or "manage".</summary>
public sealed record InviteNotebookPick(string Id, string Role);

/// <summary>The Teams and notebooks of an invite (the web's MembersPanel.tsx): when the pickers show, their words, and what a pick does.</summary>
public static class InviteExtrasRules
{
    public const string TeamsTitle = "Add to Teams";
    public const string NotebooksTitle = "Give notebooks";
    public const string NotebooksHeading = "Notebooks you manage";
    /// <summary>The access a picked notebook starts with.</summary>
    public const string DefaultRole = "edit";
    public static readonly IReadOnlyList<string> Roles = new[] { "view", "edit", "manage" };

    /// <summary>The row of pickers shows when there is a Team to join or a notebook to give.</summary>
    public static bool Offered(InviteExtrasInfo? x) => x is not null && (x.Teams.Count > 0 || x.Notebooks.Count > 0);

    public static string TeamsLabel(int picked) => picked > 0 ? $"Teams ({picked})" : TeamsTitle;
    public static string NotebooksLabel(int picked) => picked > 0 ? $"Notebooks ({picked})" : NotebooksTitle;

    public static string RoleLabel(string role) => role switch { "view" => "View", "manage" => "Manage", _ => "Edit" };

    /// <summary>Picking a Team again takes it off; a new pick goes last.</summary>
    public static IReadOnlyList<string> ToggleTeam(IReadOnlyList<string> picked, string id) =>
        picked.Contains(id) ? picked.Where(x => x != id).ToList() : picked.Append(id).ToList();

    /// <summary>Picking a notebook again takes it off; a new pick goes last, with Edit.</summary>
    public static IReadOnlyList<InviteNotebookPick> ToggleNotebook(IReadOnlyList<InviteNotebookPick> picked, string id) =>
        picked.Any(g => g.Id == id) ? picked.Where(g => g.Id != id).ToList() : picked.Append(new InviteNotebookPick(id, DefaultRole)).ToList();

    public static IReadOnlyList<InviteNotebookPick> SetRole(IReadOnlyList<InviteNotebookPick> picked, string id, string role) =>
        picked.Select(g => g.Id == id ? g with { Role = role } : g).ToList();

    private static string? NameOf(IReadOnlyList<InviteChoice> all, string id) => all.FirstOrDefault(c => c.Id == id)?.Name;

    /// <summary>The chip's words: the name, or "Team" / "Notebook" when it is no longer in the list.</summary>
    public static string TeamChip(InviteExtrasInfo x, string id) => NameOf(x.Teams, id) ?? "Team";
    public static string NotebookChip(InviteExtrasInfo x, string id) => NameOf(x.Notebooks, id) ?? "Notebook";

    public static string RemoveTeamName(InviteExtrasInfo x, string id) => $"Don’t add to {NameOf(x.Teams, id) ?? "team"}";
    public static string RemoveNotebookName(InviteExtrasInfo x, string id) => $"Don’t give {NameOf(x.Notebooks, id) ?? "notebook"}";
    public static string AccessName(InviteExtrasInfo x, string id) => $"Access to {NameOf(x.Notebooks, id) ?? "notebook"}";
}
