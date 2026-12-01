using Notivelo.Windows.Data;
using N = Notivelo.Native;

namespace Notivelo.Windows.Text;

/// <summary>A heading of the Tasks ribbon's Assignee filter: the group, plus everyone ticking it covers (the team's own people and its subteams').</summary>
public sealed record AssigneeFilterGroup(AssigneeGroup Group, IReadOnlyList<string> All);

public enum DeepLinkKind { Page, Notes, Tasks, Task, Settings, Trash }

/// <summary>Where a link into the app points (Apple's DeepLink, the web's platform/deepLinks.ts): a page, the notes, a task list or the calendar, one task, settings, the trash.</summary>
public sealed record DeepLink(string? WorkspaceId, DeepLinkKind Kind, string? Id);

/// <summary>left12: pure rules for the assignee filter grouped by team, the custom repeat's date preview and deep links (no WinUI: the unit tests compile this file).</summary>
public static class Left12Rules
{
    // ---- assignee filter grouped by team (the web's FilterChips 'assignee' options) ----

    /// <summary>The filter's headings: <see cref="Left11Rules.GroupAssignees"/>, each with the people ticking it covers. A heading with no name (a workspace with no teams) is not shown.</summary>
    public static IReadOnlyList<AssigneeFilterGroup> FilterGroups(IReadOnlyList<TeamDetail> teams, IReadOnlyList<(string Id, string Name)> people)
    {
        var known = people.ToDictionary(p => p.Id, p => p);
        return Left11Rules.GroupAssignees(teams, people, out _).Select(g =>
        {
            IEnumerable<string> ids = g.Direct;
            if (g.TeamId is not null) ids = ids.Concat(teams.Where(c => c.ParentId == g.TeamId).SelectMany(c => c.MemberIds));
            var all = ids.Distinct().Where(known.ContainsKey).OrderBy(id => known[id].Name, StringComparer.CurrentCultureIgnoreCase).ToList();
            return new AssigneeFilterGroup(g, all);
        }).ToList();
    }

    /// <summary>How a team heading reads: all of its people ticked, some, or none.</summary>
    public static string TickState(IReadOnlyCollection<string> all, ISet<string> ticked)
    {
        var n = all.Count(ticked.Contains);
        return n == 0 ? "none" : n == all.Count ? "all" : "some";
    }

    /// <summary>Clicking a heading: everything under it ticked, or (when it already was) all of it cleared.</summary>
    public static void ToggleGroup(IReadOnlyCollection<string> all, ISet<string> ticked)
    {
        if (TickState(all, ticked) == "all") foreach (var id in all) ticked.Remove(id);
        else foreach (var id in all) ticked.Add(id);
    }

    // ---- custom repeat: the next dates (the core's step_after / preview_occurrences; the stepping itself is in nv-core, shared with the other apps) ----

    /// <summary>The first occurrence strictly after <paramref name="d"/>, keeping its interval phase (the core's <c>step_after</c>); null for a date the core can't read.</summary>
    public static DateOnly? StepAfter(N.TaskRecurrence rule, DateOnly d) =>
        TaskLogic.ParseDay(N.NvCore.StepAfter(rule, TaskLogic.Day(d)));

    /// <summary>The next <paramref name="limit"/> dates from <paramref name="start"/> (inclusive), as far as the rule's end date or count allows (the core's <c>preview_occurrences</c>).</summary>
    public static IReadOnlyList<DateOnly> Preview(N.TaskRecurrence rule, DateOnly start, int limit = 4) =>
        N.NvCore.PreviewOccurrences(rule, TaskLogic.Day(start), (uint)Math.Max(0, limit))
            .Select(TaskLogic.ParseDay).Where(x => x is not null).Select(x => x!.Value).ToList();

    /// <summary>"Next: 2026-12-07, 2026-12-14, ..." (the web lists the ISO dates) or an em dash when none.</summary>
    public static string PreviewText(IReadOnlyList<DateOnly> dates) =>
        "Next: " + (dates.Count == 0 ? "—" : string.Join(", ", dates.Select(TaskLogic.Day)));

    // ---- calendar Tags and Team filters (the web's CalendarView inScope) ----

    /// <summary>Whether a task shows with the calendar's filters: any of the ticked tags, and the team (or "none": no team; a team includes its subteams).</summary>
    public static bool CalendarPasses(IReadOnlyList<string> taskTags, string? taskTeam, IReadOnlyCollection<string> tags, string? team, IReadOnlyList<TeamInfo> teams)
    {
        if (tags.Count > 0 && !taskTags.Any(tags.Contains)) return false;
        if (team is null) return true;
        if (team == "none") return taskTeam is null;
        return taskTeam is not null && (taskTeam == team || teams.Any(t => t.Id == taskTeam && t.ParentId == team));
    }

    // ---- deep links (the web's platform/deepLinks.ts, Apple's DeepLink.parse) ----

    /// <summary>Read <c>notivelo://page/&lt;id&gt;</c>, <c>notivelo://w/&lt;ws&gt;/p/&lt;page&gt;</c>, <c>/tasks/&lt;view&gt;[?task=&lt;id&gt;]</c>, <c>/settings</c>, <c>/trash</c>, and the same paths on a web address.
    /// Null for anything else. (The scheme is not checked beyond notivelo and http(s), as on the web and the Mac.)</summary>
    public static DeepLink? ParseLink(string? link)
    {
        if (string.IsNullOrWhiteSpace(link) || !Uri.TryCreate(link.Trim(), UriKind.Absolute, out var url)) return null;
        var web = url.Scheme is "http" or "https";
        if (!web && !string.Equals(url.Scheme, "notivelo", StringComparison.OrdinalIgnoreCase)) return null;
        // for the custom scheme the first segment parses as the host: notivelo://page/x is host "page", path "/x"
        var path = (web ? "" : "/" + url.Host) + url.AbsolutePath;
        var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries).Select(Uri.UnescapeDataString).ToList();
        if (parts.Count == 0) return null;
        if (parts[0] == "page" && parts.Count > 1) return new DeepLink(null, DeepLinkKind.Page, parts[1]);
        if (parts[0] != "w" || parts.Count < 2) return null;
        var ws = parts[1];
        var rest = parts.Skip(2).ToList();
        string? task = null;
        foreach (var kv in url.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var i = kv.IndexOf('=');
            if (i > 0 && kv[..i] == "task") { task = Uri.UnescapeDataString(kv[(i + 1)..].Replace('+', ' ')); break; }
        }
        switch (rest.FirstOrDefault())
        {
            case "p" when rest.Count > 1: return new DeepLink(ws, DeepLinkKind.Page, rest[1]);
            case "tasks":
                if (!string.IsNullOrEmpty(task)) return new DeepLink(ws, DeepLinkKind.Task, task);
                return new DeepLink(ws, DeepLinkKind.Tasks, rest.Count > 1 ? rest[1] : "today");
            case "settings": return new DeepLink(ws, DeepLinkKind.Settings, null);
            case "trash": return new DeepLink(ws, DeepLinkKind.Trash, null);
            default: return new DeepLink(ws, DeepLinkKind.Notes, null);
        }
    }

    /// <summary>The shell key a task list link goes to (the web's tasks/&lt;view&gt; paths); an unknown view is Today.</summary>
    public static ShellKey TasksKey(string? view) => view switch
    {
        "my" => ShellKey.MyTasks, "upcoming" => ShellKey.Upcoming, "all" => ShellKey.AllTasks, "team" => ShellKey.Team, "calendar" => ShellKey.Calendar, _ => ShellKey.Today,
    };

    /// <summary>The link among a launch's command-line arguments (a protocol launch outside the package, or a test), or null.</summary>
    public static string? LinkFromArgs(IEnumerable<string> args) => args.FirstOrDefault(a => ParseLink(a) is not null);
}
