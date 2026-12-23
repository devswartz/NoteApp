using System.Globalization;
using System.Text.Json;

namespace Notivelo.Windows.Data;

// How the task views are filtered, sorted and grouped (Apple's TaskViewState.swift, the web's taskViewState.ts): pure client code over the tasks the source has
// loaded. The state is kept per view on the device. The unit tests cover it.

public enum TaskStatusFilter { Open, Done, Any }
public enum TaskDueFilter { Any, Overdue, Today, Week, None }
/// <summary><see cref="Manual"/>: the order the person dragged the rows into (a list of task ids; the rest after it by due date), listed last in the Sort menu.</summary>
public enum TaskSort { Due, Priority, Created, Title, Manual }
/// <summary><see cref="Place"/>: by workspace, then notebook › page, with Standalone last (My Tasks opens with it; the web's 'place'). Added last: the per-view state is stored by number.</summary>
public enum TaskGrouping { None, Due, Assignee, Team, Page, Priority, Place }

/// <summary>A task with what the filters read (the list row alone carries labels). <see cref="Priority"/> is the core's 1 urgent .. 4 none.</summary>
public sealed record TaskFact(
    TaskItem Item, int Priority, string? Due, string? DueTime, string? AssigneeId, string? TeamId, IReadOnlyList<string> TagIds, string? PageId,
    string CreatedAt, string? CompletedAt, string Description, string? AssignedBy = null, string? WorkspaceId = null, string? CreatedBy = null, string? CompletedBy = null)
{
    public bool Done => Item.Done;
}

/// <summary>Who and when a task list is read for (my id, today) and the names the groups need.
/// <paramref name="Workspaces"/>: the workspaces in the user's order (id, name), for My Tasks' groups.
/// <paramref name="Tags"/>: every tag of the selected workspaces (one per id); tag and team picks match by name across them (design §4).</summary>
public sealed record TaskContext(string? Me, DateOnly Today, IReadOnlyList<MemberInfo> Members, IReadOnlyList<TeamInfo> Teams, Func<string, string?> PageTitle, TreeIndex? Tree = null,
    IReadOnlyList<(string Id, string Name)>? Workspaces = null, IReadOnlyList<TagInfo>? Tags = null, TimeZoneInfo? Zone = null);

/// <summary>Where pages sit in the notebooks (the Notebook and Section filters read it): the section of a page, the notebook of a section, a section with its subsections.</summary>
public sealed class TreeIndex
{
    private readonly Dictionary<string, string> _pageSection = new(), _sectionNotebook = new(), _sectionName = new(), _notebookName = new();
    private readonly Dictionary<string, List<string>> _children = new();

    public TreeIndex(IEnumerable<Notebook> notebooks)
    {
        foreach (var nb in notebooks)
        {
            _notebookName[nb.Id] = nb.Name;
            void Walk(Section s)
            {
                _sectionNotebook[s.Id] = nb.Id; _sectionName[s.Id] = s.Name;
                foreach (var p in s.Pages) _pageSection[p.Id] = s.Id;
                _children[s.Id] = s.Children.Select(c => c.Id).ToList();
                foreach (var c in s.Children) Walk(c);
            }
            foreach (var s in nb.Sections) Walk(s);
        }
    }

    public string? SectionOfPage(string? pageId) => pageId is not null && _pageSection.TryGetValue(pageId, out var s) ? s : null;
    public string? NotebookOfPage(string? pageId) => SectionOfPage(pageId) is { } s && _sectionNotebook.TryGetValue(s, out var n) ? n : null;
    public string? NotebookName(string id) => _notebookName.GetValueOrDefault(id);
    public string? SectionName(string id) => _sectionName.GetValueOrDefault(id);

    /// <summary>The section and everything under it (a ticked section covers its subsections, as the web's sectionDescendants).</summary>
    public HashSet<string> SectionScope(string id)
    {
        var all = new HashSet<string>();
        var todo = new Stack<string>(); todo.Push(id);
        while (todo.Count > 0)
        {
            var x = todo.Pop();
            if (!all.Add(x)) continue;
            if (_children.TryGetValue(x, out var kids)) foreach (var k in kids) todo.Push(k);
        }
        return all;
    }
}

public sealed class TaskViewState
{
    public TaskStatusFilter Status { get; set; } = TaskStatusFilter.Open;
    /// <summary>me, others, unassigned, or a user id.</summary>
    public HashSet<string> Assignee { get; set; } = new();
    public HashSet<string> Tags { get; set; } = new();
    /// <summary>"Without tags": the tasks that carry none of these tags (the web's tagsNone).</summary>
    public HashSet<string> TagsNone { get; set; } = new();
    /// <summary>Team ids, or "none".</summary>
    public HashSet<string> Teams { get; set; } = new();
    public HashSet<int> Priority { get; set; } = new();
    /// <summary>"Is not": the tasks that match none of the ticked values (the web's pick filters). Kept even with nothing ticked, so the popover remembers the choice.</summary>
    public bool AssigneeNot { get; set; }
    public bool TeamNot { get; set; }
    public bool PriorityNot { get; set; }
    public bool SourceNot { get; set; }
    /// <summary>Notebook ids: the tasks on a page in one of them ("Is not": in none of them).</summary>
    public HashSet<string> Notebooks { get; set; } = new();
    public bool NotebookNot { get; set; }
    /// <summary>Section ids: the tasks on a page in one of them or in a subsection of one.</summary>
    public HashSet<string> Sections { get; set; } = new();
    public bool SectionNot { get; set; }
    /// <summary>Who last set the assignee ("me" or a user id): the web's Assigned by filter.</summary>
    public HashSet<string> AssignedBy { get; set; } = new();
    public bool AssignedByNot { get; set; }
    public TaskDueFilter Due { get; set; } = TaskDueFilter.Any;
    /// <summary>notes, standalone.</summary>
    public HashSet<string> Source { get; set; } = new();
    /// <summary>Page ids: the tasks on one of these pages (the note's Task menu, "Open in Tasks"; the web's <c>?page=</c>). Not in the filter menus.</summary>
    public HashSet<string> Pages { get; set; } = new();
    public bool PageNot { get; set; }
    public bool IncludeSubteams { get; set; } = true;
    public string Q { get; set; } = "";
    public TaskSort Sort { get; set; } = TaskSort.Due;
    public TaskGrouping Group { get; set; } = TaskGrouping.Due;
    /// <summary>Kept for the stored state of older builds; Upcoming is always mine now (its Me is locked, as on the web).</summary>
    public bool UpcomingEveryone { get; set; }
    /// <summary>The Completed toggle: the view's finished tasks in a section at the bottom (the web's showCompleted).</summary>
    public bool ShowCompleted { get; set; }
    /// <summary>Tasks across workspaces: the view shows as a calendar (the header's List | Calendar), <see cref="CalendarWeek"/> a week rather than a month.
    /// Part of the view's state on this device and of a saved view; not part of <see cref="SameSetup"/> (only a saved view's differs, see TasksAcrossRules).</summary>
    public bool Calendar { get; set; }
    public bool CalendarWeek { get; set; }
    /// <summary>Team: by person (the cards) or by team.</summary>
    public bool TeamByTeam { get; set; }
    /// <summary>Team by person: the one person shown ("none": unassigned); null: everyone.</summary>
    public string? TeamFocus { get; set; }

    public static readonly string[] Kinds = { "status", "assignee", "tags", "team", "priority", "due", "source", "notags", "notebook", "section", "assignedby", "page" };

    public bool IsOn(string kind) => kind switch
    {
        "status" => Status != TaskStatusFilter.Open, "assignee" => Assignee.Count > 0, "tags" => Tags.Count > 0, "team" => Teams.Count > 0,
        "priority" => Priority.Count > 0, "due" => Due != TaskDueFilter.Any, "source" => Source.Count > 0, "notags" => TagsNone.Count > 0, "notebook" => Notebooks.Count > 0, "section" => Sections.Count > 0, "assignedby" => AssignedBy.Count > 0, "page" => Pages.Count > 0, _ => false,
    };

    public IReadOnlyList<string> ActiveKinds => Kinds.Where(IsOn).ToList();
    /// <summary>The conditions other than Status.</summary>
    public IReadOnlyList<string> ActiveFilters => ActiveKinds.Where(k => k != "status").ToList();
    public bool AnyFilter => ActiveKinds.Count > 0 || Q.Trim().Length > 0;

    public void Clear(string kind)
    {
        switch (kind)
        {
            case "status": Status = TaskStatusFilter.Open; break;
            case "assignee": Assignee = new(); AssigneeNot = false; break;
            case "tags": Tags = new(); break;
            case "notags": TagsNone = new(); break;
            case "notebook": Notebooks = new(); NotebookNot = false; break;
            case "section": Sections = new(); SectionNot = false; break;
            case "assignedby": AssignedBy = new(); AssignedByNot = false; break;
            case "team": Teams = new(); TeamNot = false; break;
            case "priority": Priority = new(); PriorityNot = false; break;
            case "due": Due = TaskDueFilter.Any; break;
            case "source": Source = new(); SourceNot = false; break;
            case "page": Pages = new(); PageNot = false; break;
        }
    }

    public void ClearAll() { foreach (var k in Kinds) Clear(k); Q = ""; }

    /// <summary>How a built-in view opens (the web's viewDefaults): My Tasks grouped by workspace and page, All tasks not grouped, Team by assignee, the others by due
    /// date; no filters, sorted by due date, Completed off.</summary>
    public static TaskViewState Defaults(TaskViewKind view) => new()
    {
        Group = view switch { TaskViewKind.MyTasks => TaskGrouping.Place, TaskViewKind.All => TaskGrouping.None, TaskViewKind.Team => TaskGrouping.Assignee, _ => TaskGrouping.Due },
    };

    /// <summary>The view is as it opens (<see cref="Defaults"/>): no Reset to offer.</summary>
    public bool IsDefaultFor(TaskViewKind view) => SameSetup(this, Defaults(view));

    /// <summary>Today, Upcoming and My Tasks only ever show my tasks: their Me is locked and the Assignee filter doesn't apply (the web's lockedMe).</summary>
    public static bool LockedMe(TaskViewKind view) => view is TaskViewKind.Today or TaskViewKind.Upcoming or TaskViewKind.MyTasks;

    /// <summary>The same filters, search, sort, group and Completed toggle (the web's sameSetup).</summary>
    public static bool SameSetup(TaskViewState a, TaskViewState b) =>
        a.ShowCompleted == b.ShowCompleted && SavedViewRules.ToQueryJson(a) == SavedViewRules.ToQueryJson(b);

    /// <summary>The filters or search narrow the list beyond <paramref name="opened"/> (as opposed to only laying it out differently): the "n of m" count shows.</summary>
    public static bool Narrows(TaskViewState current, TaskViewState opened)
    {
        static TaskViewState Filters(TaskViewState s) { var c = new TaskViewState(); SavedViewRules.Apply(s, c); c.Sort = TaskSort.Due; c.Group = TaskGrouping.None; c.ShowCompleted = false; return c; }
        return !SameSetup(Filters(current), Filters(opened));
    }

    /// <summary>Back to <paramref name="opened"/>: its filters, search, sort, group and Completed toggle (the web's Reset).</summary>
    public void ResetTo(TaskViewState opened)
    {
        SavedViewRules.Apply(opened, this);
        ShowCompleted = opened.ShowCompleted;
    }

    /// <summary>A copy (the setup a view opened with).</summary>
    public TaskViewState Copy() { var c = new TaskViewState(); c.ResetTo(this); c.TeamByTeam = TeamByTeam; c.Calendar = Calendar; c.CalendarWeek = CalendarWeek; return c; }

    public static bool Toggle<T>(HashSet<T> set, T value) { if (!set.Remove(value)) { set.Add(value); return true; } return false; }

    /// <summary>The stored state's version: 2 since My Tasks opens grouped by workspace and page, 3 since All tasks opens ungrouped (states of older builds read 0).</summary>
    public int V { get; set; }

    public string ToJson() { V = 3; return JsonSerializer.Serialize(this); }

    /// <summary>A view's stored state (<paramref name="json"/>), or how it opens when none is stored. My Tasks' state from before v2 was grouped by due date only
    /// because that was the one default: it moves to the new one (by workspace and page), and so does All tasks' from before v3 (no groups).</summary>
    public static TaskViewState Stored(TaskViewKind view, string? json)
    {
        if (string.IsNullOrEmpty(json)) return Defaults(view);
        var s = FromJson(json);
        if (view == TaskViewKind.MyTasks && s.V < 2 && s.Group == TaskGrouping.Due) s.Group = TaskGrouping.Place;
        if (view == TaskViewKind.All && s.V < 3 && s.Group == TaskGrouping.Due) s.Group = TaskGrouping.None;
        return s;
    }

    public static TaskViewState FromJson(string? json)
    {
        if (string.IsNullOrEmpty(json)) return new();
        try { return JsonSerializer.Deserialize<TaskViewState>(json) ?? new(); } catch (Exception) { return new(); }
    }

    // ---- words ----
    public static string StatusLabel(TaskStatusFilter s) => s switch { TaskStatusFilter.Open => "Open", TaskStatusFilter.Done => "Completed", _ => "All" };
    public static string DueLabel(TaskDueFilter d) => d switch
    {
        TaskDueFilter.Any => "Any", TaskDueFilter.Overdue => "Overdue", TaskDueFilter.Today => "Today or earlier", TaskDueFilter.Week => "Next 7 days", _ => "No date",
    };
    public static string SortLabel(TaskSort s) => s switch { TaskSort.Due => "Due date", TaskSort.Priority => "Priority", TaskSort.Created => "Newest", TaskSort.Manual => "Manual", _ => "Name" };
    public static string GroupLabel(TaskGrouping g) => g switch
    {
        TaskGrouping.None => "None", TaskGrouping.Due => "Due date", TaskGrouping.Assignee => "Assignee", TaskGrouping.Team => "Team", TaskGrouping.Page => "Page",
        TaskGrouping.Place => "Workspace & page", _ => "Priority",
    };

    /// <summary>The Group menu's order (the web's GROUP_OPTIONS).</summary>
    public static readonly TaskGrouping[] GroupMenu = { TaskGrouping.None, TaskGrouping.Due, TaskGrouping.Assignee, TaskGrouping.Team, TaskGrouping.Page, TaskGrouping.Place, TaskGrouping.Priority };
    public static string PriorityLabel(int p) => p >= 4 ? "No priority" : p switch { 1 => "Urgent", 2 => "High", _ => "Medium" };
    public static string KindLabel(string k) => k switch
    {
        "status" => "Status", "assignee" => "Assignee", "tags" => "Tags", "team" => "Team", "priority" => "Priority", "due" => "Due", "notags" => "Without tags", "notebook" => "Notebook", "section" => "Section", "assignedby" => "Assigned by", "page" => "Page", _ => "Source",
    };

    /// <summary>"Assignee: Me, Ann" for the summary line.</summary>
    public string Summary(string kind, TaskContext ctx, IReadOnlyList<TagInfo> tags)
    {
        IEnumerable<string> values = kind switch
        {
            "status" => new[] { StatusLabel(Status) },
            "assignee" => Assignee.OrderBy(x => x).Select(v => v switch
            {
                "me" => "Me", "others" => "Someone else", "unassigned" => "Unassigned", _ => ctx.Members.FirstOrDefault(m => m.Id == v)?.Name ?? "Someone",
            }),
            "tags" => Tags.Select(id => tags.FirstOrDefault(t => t.Id == id)?.Name).Where(n => n is not null).Select(n => n!).OrderBy(n => n),
            "notags" => TagsNone.Select(id => tags.FirstOrDefault(t => t.Id == id)?.Name).Where(n => n is not null).Select(n => n!).OrderBy(n => n),
            "notebook" => Notebooks.Select(id => ctx.Tree?.NotebookName(id) ?? "Notebook").OrderBy(n => n),
            "section" => Sections.Select(id => ctx.Tree?.SectionName(id) ?? "Section").OrderBy(n => n),
            "assignedby" => AssignedBy.Select(v => v == "me" ? "Me" : ctx.Members.FirstOrDefault(m => m.Id == v)?.Name ?? "Someone").OrderBy(n => n),
            "team" => Teams.Select(id => id == "none" ? "No team" : ctx.Teams.FirstOrDefault(t => t.Id == id)?.Label ?? "Team").OrderBy(n => n),
            "priority" => Priority.OrderBy(p => p).Select(PriorityLabel),
            "page" => Pages.Select(id => ctx.PageTitle(id) is { Length: > 0 } t ? t : "Untitled").OrderBy(n => n),
            "due" => new[] { DueLabel(Due) },
            _ => Source.OrderBy(s => s).Select(s => s == "notes" ? "On pages" : "Standalone"),
        };
        var not = kind switch { "assignee" => AssigneeNot, "team" => TeamNot, "priority" => PriorityNot, "source" => SourceNot, "notebook" => NotebookNot, "section" => SectionNot, "assignedby" => AssignedByNot, "page" => PageNot, _ => false };
        return KindLabel(kind) + (not ? " is not " : ": ") + string.Join(", ", values);
    }
}

/// <summary>The lists, the filters, the sort and the groups (Apple's TaskBuckets and TaskViewState.filter/sorted/grouped).</summary>
public static class TaskViewLogic
{
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    private static string Day(DateOnly d) => d.ToString("yyyy-MM-dd", Inv);

    /// <summary>Upcoming covers tomorrow through this many days ahead (today belongs to Today): the web's UPCOMING_DAYS.</summary>
    public const int UpcomingSpan = 14;

    /// <summary>The days Upcoming covers: tomorrow … today + <see cref="UpcomingSpan"/> (its day strip).</summary>
    public static IReadOnlyList<DateOnly> UpcomingDays(DateOnly today) => Enumerable.Range(1, UpcomingSpan).Select(today.AddDays).ToList();

    /// <summary>Whose task it is (the web's isMine): assigned to <paramref name="me"/>, or assigned to nobody and created by them.</summary>
    public static bool IsMine(string? assigneeId, string? createdBy, string? me) => me is not null && (assigneeId ?? createdBy) == me;

    private static bool Mine(TaskFact t, TaskContext ctx) => IsMine(t.AssigneeId, t.CreatedBy, ctx.Me);

    /// <summary>Whether a task (open or done) belongs to a view's starting set: Today (mine, due today or earlier), Upcoming (mine, due tomorrow through 14 days
    /// ahead), My Tasks (mine, any date or none), All and Team (everyone's). The web's inBase.</summary>
    public static bool InBase(TaskViewKind view, TaskFact t, TaskContext ctx)
    {
        var today = Day(ctx.Today);
        return view switch
        {
            TaskViewKind.Today => Mine(t, ctx) && t.Due is { } d && string.CompareOrdinal(d, today) <= 0,
            TaskViewKind.MyTasks => Mine(t, ctx),
            TaskViewKind.Upcoming => Mine(t, ctx) && t.Due is { } d && string.CompareOrdinal(d, today) > 0 && string.CompareOrdinal(d, Day(ctx.Today.AddDays(UpcomingSpan))) <= 0,
            _ => true,
        };
    }

    /// <summary>The open tasks a view lists before the conditions (<see cref="InBase"/>). <paramref name="everyone"/> is no longer read: Upcoming is always mine.</summary>
    public static IReadOnlyList<TaskFact> Base(TaskViewKind view, IEnumerable<TaskFact> all, TaskContext ctx, bool everyone = false) =>
        all.Where(t => !t.Done && InBase(view, t, ctx)).ToList();

    /// <summary>The finished tasks of a view's Completed section (the web's useDoneFilter): Today's are mine completed today, Upcoming's mine due in its range,
    /// My Tasks' mine, the others everyone's; then the conditions; newest completion first.</summary>
    public static IReadOnlyList<TaskFact> Completed(TaskViewKind view, IEnumerable<TaskFact> all, TaskViewState s, TaskContext ctx)
    {
        bool Fits(TaskFact t) => view switch
        {
            TaskViewKind.Today => Mine(t, ctx) && CompletedDay(t, ctx.Zone) == ctx.Today,
            _ => InBase(view, t, ctx),
        };
        var done = all.Where(t => t.Done && Fits(t));
        return Filter(done, LockedFilters(view, s), ctx).OrderByDescending(t => t.CompletedAt ?? "", StringComparer.Ordinal).ToList();
    }

    /// <summary>The local day a task was completed (null: not known).</summary>
    public static DateOnly? CompletedDay(TaskFact t, TimeZoneInfo? zone = null) =>
        t.CompletedAt is { } c && DateTimeOffset.TryParse(c, Inv, DateTimeStyles.AssumeUniversal, out var o) ? DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(o, zone ?? TimeZoneInfo.Local).DateTime) : null;

    /// <summary>The finished tasks by completion day, newest first: "Today", "Yesterday", then the date.</summary>
    public static IReadOnlyList<TaskGroup> CompletedGroups(IEnumerable<TaskFact> done, DateOnly today)
    {
        var groups = new List<TaskGroup>();
        foreach (var g in done.GroupBy(t => CompletedDay(t)))
        {
            var title = g.Key is not { } d ? "Earlier" : d == today ? "Today" : d == today.AddDays(-1) ? "Yesterday" : d.ToString("ddd d MMM", CultureInfo.CurrentCulture);
            var items = g.Select(t => t.Item).ToList();
            groups.Add(new TaskGroup(title, items.Count, false, items, Key: "done:" + (g.Key?.ToString("yyyy-MM-dd", Inv) ?? "")));
        }
        return groups;
    }

    /// <summary>The conditions as they apply to a view: Today, Upcoming and My Tasks are mine by their base, so Assignee doesn't apply there (the web's effectiveFilters).</summary>
    public static TaskViewState LockedFilters(TaskViewKind view, TaskViewState s)
    {
        if (!TaskViewState.LockedMe(view) || s.Assignee.Count == 0) return s;
        var c = s.Copy();
        c.Assignee = new(); c.AssigneeNot = false;
        return c;
    }

    /// <summary>The tasks that pass the conditions (Status is the caller's: it picks open or done first). The search text applies with <paramref name="includeSearch"/>.</summary>
    public static IReadOnlyList<TaskFact> Filter(IEnumerable<TaskFact> list, TaskViewState s, TaskContext ctx, bool includeSearch = true)
    {
        var today = Day(ctx.Today); var weekEnd = Day(ctx.Today.AddDays(7));
        var query = includeSearch ? s.Q.Trim().ToLowerInvariant() : "";
        var scope = new Dictionary<string, HashSet<string>>();
        var teamNames = ctx.Teams.Select(t => (t.Id, t.Label)).ToList();
        foreach (var id in s.Teams.Where(x => x != "none"))
        {
            // a team picked in one workspace matches the team of the same name in the others (design §4), each with its own subteams; a subteam's
            // name includes its parent's, so "Staff › Music" isn't "Youth › Music"
            var ids = TasksAcrossRules.ExpandByName(new[] { id }, teamNames);
            if (s.IncludeSubteams) foreach (var t in ctx.Teams.Where(t => t.ParentId is { } p && ids.Contains(p)).ToList()) ids.Add(t.Id);
            scope[id] = ids;
        }
        var tagNames = (ctx.Tags ?? Array.Empty<TagInfo>()).Select(t => (t.Id, t.Name)).ToList();
        var tagsAny = s.Tags.Count == 0 ? s.Tags : TasksAcrossRules.ExpandByName(s.Tags, tagNames);
        var tagsNone = s.TagsNone.Count == 0 ? s.TagsNone : TasksAcrossRules.ExpandByName(s.TagsNone, tagNames);
        bool Pass(TaskFact t)
        {
            if (query.Length > 0 && !t.Item.Title.ToLowerInvariant().Contains(query) && !t.Description.ToLowerInvariant().Contains(query)) return false;
            if (s.Assignee.Count > 0)
            {
                var hit = s.Assignee.Any(v => v switch
                {
                    "me" => Mine(t, ctx),
                    "unassigned" => t.AssigneeId is null,
                    "others" => t.AssigneeId is not null && t.AssigneeId != ctx.Me,
                    _ => t.AssigneeId == v,
                });
                if (hit == s.AssigneeNot) return false;
            }
            if (s.AssignedBy.Count > 0 && s.AssignedBy.Any(v => (v == "me" ? ctx.Me : v) is { } who && who == t.AssignedBy) == s.AssignedByNot) return false;
            if (s.Priority.Count > 0 && s.Priority.Contains(t.Priority) == s.PriorityNot) return false;
            switch (s.Due)
            {
                case TaskDueFilter.Overdue: if (t.Due is not { } o || string.CompareOrdinal(o, today) >= 0) return false; break;
                case TaskDueFilter.Today: if (t.Due is not { } d || string.CompareOrdinal(d, today) > 0) return false; break;
                case TaskDueFilter.Week: if (t.Due is not { } w || string.CompareOrdinal(w, weekEnd) > 0) return false; break;
                case TaskDueFilter.None: if (t.Due is not null) return false; break;
            }
            if (s.Source.Count > 0 && s.Source.Any(v => v == "notes" ? t.PageId is not null : t.PageId is null) == s.SourceNot) return false;
            if (s.Notebooks.Count > 0 && (ctx.Tree?.NotebookOfPage(t.PageId) is { } nb && s.Notebooks.Contains(nb)) == s.NotebookNot) return false;
            if (s.Sections.Count > 0 && (ctx.Tree?.SectionOfPage(t.PageId) is { } sec && s.Sections.Any(v => ctx.Tree.SectionScope(v).Contains(sec))) == s.SectionNot) return false;
            if (s.Pages.Count > 0 && (t.PageId is not null && s.Pages.Contains(t.PageId)) == s.PageNot) return false;
            if (tagsAny.Count > 0 && !t.TagIds.Any(tagsAny.Contains)) return false;
            if (tagsNone.Count > 0 && t.TagIds.Any(tagsNone.Contains)) return false;
            if (s.Teams.Count > 0)
            {
                var team = t.TeamId;
                var hit = s.Teams.Any(v => v == "none" ? team is null : team is not null && scope.TryGetValue(v, out var ids) && ids.Contains(team));
                if (hit == s.TeamNot) return false;
            }
            return true;
        }
        return list.Where(Pass).ToList();
    }

    /// <summary>Sort by <paramref name="key"/>; for <see cref="TaskSort.Manual"/> the tasks in <paramref name="order"/> come first in its order, the others after
    /// them by due date.</summary>
    public static IReadOnlyList<TaskFact> Sorted(IEnumerable<TaskFact> list, TaskSort key, IReadOnlyList<string>? order = null)
    {
        var l = list.ToList();
        static int ByDue(TaskFact a, TaskFact b)
        {
            var c = string.CompareOrdinal(a.Due ?? "9999", b.Due ?? "9999");
            if (c == 0) c = string.CompareOrdinal(a.DueTime ?? "99", b.DueTime ?? "99");
            if (c == 0) c = a.Priority.CompareTo(b.Priority);
            return c != 0 ? c : string.CompareOrdinal(a.CreatedAt, b.CreatedAt);
        }
        var rank = new Dictionary<string, int>();
        if (key == TaskSort.Manual && order is not null) for (var i = 0; i < order.Count; i++) rank.TryAdd(order[i], i);
        Comparison<TaskFact> cmp = key switch
        {
            TaskSort.Due => ByDue,
            TaskSort.Manual => (a, b) =>
            {
                var ra = rank.TryGetValue(a.Item.Id, out var x) ? x : int.MaxValue;
                var rb = rank.TryGetValue(b.Item.Id, out var y) ? y : int.MaxValue;
                return ra != rb ? ra.CompareTo(rb) : ByDue(a, b);
            },
            TaskSort.Priority => (a, b) => { var c = a.Priority.CompareTo(b.Priority); return c != 0 ? c : string.CompareOrdinal(a.Due ?? "9999", b.Due ?? "9999"); },
            TaskSort.Created => (a, b) => string.CompareOrdinal(b.CreatedAt, a.CreatedAt),
            _ => (a, b) => string.Compare(a.Item.Title, b.Item.Title, StringComparison.CurrentCultureIgnoreCase),
        };
        // a stable sort (List.Sort is not)
        return l.Select((t, i) => (t, i)).OrderBy(x => x, Comparer<(TaskFact t, int i)>.Create((x, y) => { var c = cmp(x.t, y.t); return c != 0 ? c : x.i.CompareTo(y.i); })).Select(x => x.t).ToList();
    }

    /// <summary>The heading of a day: "Today · Sat 21 Nov", "Tomorrow · Sun 22 Nov", a weekday, then "30 Nov".</summary>
    public static string DayTitle(string day, DateOnly today)
    {
        if (TaskLogic.ParseDay(day) is not { } d) return day;
        var n = d.DayNumber - today.DayNumber;
        var ci = CultureInfo.CurrentCulture;
        return n switch
        {
            0 => "Today · " + d.ToString("ddd d MMM", ci), 1 => "Tomorrow · " + d.ToString("ddd d MMM", ci),
            >= 2 and <= 6 => d.ToString("dddd", ci), _ => d.ToString("ddd d MMM", ci),
        };
    }

    /// <summary>The tasks sorted, then grouped: Overdue first, then the others in order, with "No date", "Unassigned", "No team" and "Not on a page" last. Due-date groups
    /// are Overdue, one per day, No date; <paramref name="perDay"/> gives the days Upcoming's headings.</summary>
    public static IReadOnlyList<TaskGroup> Grouped(IEnumerable<TaskFact> list, TaskGrouping key, TaskSort sort, TaskContext ctx, bool perDay = false, IReadOnlyList<string>? manualOrder = null)
    {
        if (key == TaskGrouping.Place) return PlaceGroups(list, sort, ctx, manualOrder);
        var items = Sorted(list, sort, manualOrder);
        if (key == TaskGrouping.None) return items.Count == 0 ? Array.Empty<TaskGroup>() : new[] { new TaskGroup("", items.Count, false, items.Select(t => t.Item).ToList(), Adds: new GroupAdds()) };
        var order = new List<string>();
        var names = new Dictionary<string, string>();
        var blocks = new Dictionary<string, (string Title, bool Overdue, List<TaskItem> Tasks, GroupAdds? Adds)>();
        // a group's Add task inherits its day, assignee or team (the web's groupBy extras); Overdue has no Add task
        // sortBy: what the group is ordered by when that isn't its key (a name)
        void Add(string k, string title, TaskFact t, bool overdue = false, GroupAdds? adds = null, string? sortBy = null)
        {
            if (sortBy is not null) names[k] = sortBy;
            if (!blocks.ContainsKey(k)) { blocks[k] = (title, overdue, new List<TaskItem>(), overdue ? null : adds ?? new GroupAdds()); order.Add(k); }
            blocks[k].Tasks.Add(t.Item);
        }
        var today = Day(ctx.Today);
        // teams of the same name in several workspaces are one group (design §4): the first team listed with that label names it
        var teams = TaskLogic.Order(ctx.Teams).ToList();
        var teamGroup = new Dictionary<string, int>();
        if (key == TaskGrouping.Team)
        {
            var byLabel = new Dictionary<string, int>();
            for (var i = 0; i < teams.Count; i++)
            {
                var label = TasksAcrossRules.NameKey(teams[i].Label);
                byLabel.TryAdd(label, i);
                teamGroup.TryAdd(teams[i].Id, byLabel[label]);
            }
        }
        foreach (var t in items)
        {
            switch (key)
            {
                case TaskGrouping.Due:
                    if (t.Due is { } d)
                    {
                        if (string.CompareOrdinal(d, today) < 0) Add("!overdue", "Overdue", t, true);
                        else Add(d, perDay && d != today ? UpcomingTitle(d, ctx.Today) : DayTitle(d, ctx.Today), t, adds: new GroupAdds(SetsDue: true, DueDate: d));
                    }
                    else Add("~none", "No date", t, adds: new GroupAdds(SetsDue: true));
                    break;
                case TaskGrouping.Assignee:
                    if (ctx.Members.FirstOrDefault(m => m.Id == t.AssigneeId) is { } m) Add("a" + m.Id, m.Name, t, adds: new GroupAdds(SetsAssignee: true, AssigneeId: m.Id), sortBy: m.Name);
                    else Add("~", "Unassigned", t, adds: new GroupAdds(SetsAssignee: true));
                    break;
                case TaskGrouping.Priority:
                    Add(t.Priority.ToString(Inv), t.Priority >= 4 ? "No priority" : "Priority " + t.Priority, t);
                    break;
                case TaskGrouping.Team:
                    if (t.TeamId is { } id && teamGroup.TryGetValue(id, out var at)) Add("t" + at.ToString("D5", Inv), teams[at].Label, t, adds: new GroupAdds(TeamId: teams[at].Id));
                    else Add("~", "No team", t);
                    break;
                case TaskGrouping.Page:
                    if (t.PageId is { } pid && ctx.PageTitle(pid) is { } title) Add("p" + pid, title.Length == 0 ? "Untitled" : title, t, sortBy: title.Length == 0 ? "Untitled" : title);
                    else Add("~", "Not on a page", t);
                    break;
            }
        }
        static int Rank(string k) => k.StartsWith('!') ? 0 : k.StartsWith('~') ? 2 : 1;
        // people and pages by name (people of the same name by id, pages in the order of their first task), the other groups by key
        return order.OrderBy(k => Rank(k)).ThenBy(k => names.GetValueOrDefault(k, ""), StringComparer.CurrentCulture).ThenBy(k => key == TaskGrouping.Page ? "" : k, StringComparer.Ordinal)
            .Select(k => new TaskGroup(blocks[k].Title, blocks[k].Tasks.Count, blocks[k].Overdue, blocks[k].Tasks, Key: k, Adds: blocks[k].Adds)).ToList();
    }

    /// <summary>An Upcoming day's heading: "Tomorrow", then "Thu 11 Dec" (the web's upcomingGroups).</summary>
    public static string UpcomingTitle(string day, DateOnly today)
    {
        if (TaskLogic.ParseDay(day) is not { } d) return day;
        return d == today.AddDays(1) ? "Tomorrow" : d.ToString("ddd d MMM", CultureInfo.CurrentCulture);
    }

    /// <summary>My Tasks' groups (the web's placeGroups): by workspace (in the user's order), then "Notebook › Page" by name, with "Other pages" (a page this device
    /// doesn't know) and "Standalone" (no page) last in each workspace. Inside a group: due date (undated last), then priority, then time and age, unless another sort
    /// is picked. Each group carries its workspace's name for the workspace headings.</summary>
    public static IReadOnlyList<TaskGroup> PlaceGroups(IEnumerable<TaskFact> list, TaskSort sort, TaskContext ctx, IReadOnlyList<string>? manualOrder = null)
    {
        var ws = ctx.Workspaces ?? Array.Empty<(string Id, string Name)>();
        var rank = ws.Select((w, i) => (w.Id, i)).ToDictionary(x => x.Id, x => x.i);
        var map = new Dictionary<string, (string Label, string? WsId, int Ws, int Kind, List<TaskFact> Tasks)>();
        foreach (var t in list)
        {
            var title = t.PageId is { } pid ? ctx.PageTitle(pid) : null;
            var nb = t.PageId is { } p2 && ctx.Tree?.NotebookOfPage(p2) is { } nbId ? ctx.Tree.NotebookName(nbId) : null;
            var known = title is not null;
            var kind = known ? 0 : t.PageId is not null ? 1 : 2;
            var key = (t.WorkspaceId ?? "") + ":" + (known ? t.PageId : kind == 1 ? "~page" : "~none");
            if (!map.TryGetValue(key, out var g))
            {
                var label = known ? (nb is { Length: > 0 } ? nb + " › " : "") + (title!.Length == 0 ? "Untitled" : title) : kind == 1 ? "Other pages" : "Standalone";
                map[key] = g = (label, t.WorkspaceId, t.WorkspaceId is { } w && rank.TryGetValue(w, out var r) ? r : 1_000_000, kind, new List<TaskFact>());
            }
            g.Tasks.Add(t);
        }
        static int ByDueThenPriority(TaskFact a, TaskFact b)
        {
            var c = string.CompareOrdinal(a.Due ?? "9999", b.Due ?? "9999");
            if (c == 0) c = a.Priority.CompareTo(b.Priority);
            if (c == 0) c = string.CompareOrdinal(a.DueTime ?? "99", b.DueTime ?? "99");
            return c != 0 ? c : string.CompareOrdinal(a.CreatedAt, b.CreatedAt);
        }
        string WsName(string? id) => id is not null && ws.FirstOrDefault(w => w.Id == id) is { Name: { } n } && n.Length > 0 ? n : "Shared with you";
        return map.OrderBy(kv => kv.Value.Ws).ThenBy(kv => kv.Value.WsId ?? "", StringComparer.Ordinal).ThenBy(kv => kv.Value.Kind)
            .ThenBy(kv => kv.Value.Label.ToLowerInvariant(), StringComparer.CurrentCulture).ThenBy(kv => kv.Key, StringComparer.Ordinal)
            .Select(kv =>
            {
                var tasks = sort == TaskSort.Due ? kv.Value.Tasks.Select((t, i) => (t, i)).OrderBy(x => x, Comparer<(TaskFact t, int i)>.Create((x, y) => { var c = ByDueThenPriority(x.t, y.t); return c != 0 ? c : x.i.CompareTo(y.i); })).Select(x => x.t).ToList()
                    : Sorted(kv.Value.Tasks, sort, manualOrder).ToList();
                return new TaskGroup(kv.Value.Label, tasks.Count, false, tasks.Select(t => t.Item).ToList(), Key: kv.Key, Workspace: WsName(kv.Value.WsId), WorkspaceId: kv.Value.WsId ?? "");
            }).ToList();
    }

    /// <summary>One person's open, overdue and done-this-week numbers on the Team cards.</summary>
    public static (int Open, int Overdue, int Done) PersonStats(IEnumerable<TaskFact> theirs, TaskContext ctx)
    {
        var today = Day(ctx.Today);
        var weekAgo = ctx.Today.AddDays(-7);
        var all = theirs.ToList();
        var open = all.Where(t => !t.Done).ToList();
        var overdue = open.Count(t => t.Due is { } d && string.CompareOrdinal(d, today) < 0);
        var done = all.Count(t => t.Done && CompletedDay(t, ctx.Zone) is { } d && d > weekAgo);
        return (open.Count, overdue, done);
    }

    /// <summary>The rows a list has: an undated subtask whose parent is listed shows under it and is no row of its own (the web's ownRows).</summary>
    public static IReadOnlyList<TaskFact> OwnRows(IReadOnlyList<TaskFact> list)
    {
        var listed = list.Select(t => t.Item.Id).ToHashSet();
        return list.Where(t => !Text.NoteTaskPicks.HiddenUnderParent(t.Item.ParentId, t.Due is not null, listed)).ToList();
    }

    /// <summary>The panel's counts: how many rows Today (and whether any is overdue), My Tasks and Upcoming open with (the web's baseCount).</summary>
    public static TaskCounts Counts(IEnumerable<TaskFact> all, TaskContext ctx)
    {
        var facts = all.ToList();
        IReadOnlyList<TaskFact> Rows(TaskViewKind view) => OwnRows(Base(view, facts, ctx));
        var due = Rows(TaskViewKind.Today);
        return new TaskCounts(due.Count, due.Any(t => string.CompareOrdinal(t.Due, Day(ctx.Today)) < 0), Rows(TaskViewKind.MyTasks).Count, Rows(TaskViewKind.Upcoming).Count);
    }

    /// <summary>The numbers on Today: what I completed today, my tasks left, the streak and the last seven days (whoever the completed tasks belong to).</summary>
    public static TodayStats Stats(IEnumerable<TaskFact> all, TaskContext ctx)
    {
        var facts = all.ToList();
        var days = facts.Where(t => t.Done && ctx.Me is not null && t.CompletedBy == ctx.Me).Select(t => CompletedDay(t, ctx.Zone)).Where(d => d is not null).Select(d => d!.Value).ToList();
        var done = days.Count(d => d == ctx.Today);
        var left = facts.Count(t => !t.Done && Mine(t, ctx) && t.Due is { } d && string.CompareOrdinal(d, Day(ctx.Today)) <= 0);
        var streak = 0;
        for (var d = days.Contains(ctx.Today) ? ctx.Today : ctx.Today.AddDays(-1); days.Contains(d); d = d.AddDays(-1)) streak++;
        var week = Enumerable.Range(0, 7).Select(i => days.Contains(ctx.Today.AddDays(i - 6))).ToList();
        return new TodayStats(done, left, streak, week, done + left == 0 ? 0 : (double)done / (done + left));
    }

    /// <summary>My open tasks due today or earlier (the taskbar badge: Apple's AppBadge, the web's dueTodayCount).</summary>
    public static int DueTodayCount(IEnumerable<TaskFact> all, TaskContext ctx)
    {
        var today = Day(ctx.Today);
        return all.Count(t => !t.Done && Mine(t, ctx) && t.Due is { } d && string.CompareOrdinal(d, today) <= 0);
    }
}
