using System.Globalization;

namespace Notivelo.Windows.Data;

// The Tasks page redesign (docs/design/tasks-page.md on main, the web's src/pages/tasks/viewSetup.ts, ListViews.tsx and lib/taskViews.ts): what each view
// opens with, the filter bar's "n of m" and Reset, the view's groups (Today's, Upcoming's days, My Tasks' places, Team's numbers), the Completed section,
// the empty states, the ribbon's targets and the saved views' order. Pure: the unit tests cover it (Left23TasksPageTests).

/// <summary>The open view's tasks and counts (the web's ViewModel): the open tasks shown, the "of m" (what the view lists as it opens), and whether filters
/// narrow it (<see cref="Narrowed"/>) or anything differs from how it opened (<see cref="Dirty"/>).</summary>
public sealed record TaskViewModel(TaskViewKind Base, IReadOnlyList<TaskFact> List, int Total, bool Narrowed, bool Dirty);

/// <summary>An empty view's look: emoji, bold line, one muted sentence, at most one button.</summary>
public enum EmptyAction { None, Reset, PlanAhead, NewTask, AllWorkspaces }
public sealed record EmptyLook(string? Emoji, string Title, string? Text, EmptyAction Action);

/// <summary>Where a page sits, for My Tasks' "Notebook › Page" groups (null title: not a page this device knows).</summary>
public sealed record PlaceInfo(string? Notebook, string? Title);

public static class TaskPageRules
{
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    /// <summary>Upcoming covers tomorrow through this many days ahead (today belongs to Today).</summary>
    public const int UpcomingDays = 14;

    /// <summary>The ribbon's words for a disabled action with nothing to act on.</summary>
    public const string PickFirst = "Select tasks first (click the box left of a task)";

    private static string Day(DateOnly d) => d.ToString("yyyy-MM-dd", Inv);

    /// <summary>How a built-in view opens: no filters, sort by due date; All tasks ungrouped, Team by assignee, My Tasks by workspace and page, Today and Upcoming by date.</summary>
    public static TaskViewState Defaults(TaskViewKind kind) => new()
    {
        Sort = TaskSort.Due,
        Group = kind switch { TaskViewKind.All => TaskGrouping.None, TaskViewKind.Team => TaskGrouping.Assignee, TaskViewKind.MyTasks => TaskGrouping.Place, _ => TaskGrouping.Due },
    };

    /// <summary>Today, Upcoming and My Tasks only ever show my tasks: their Me chip is locked and the Assignee filter doesn't apply.</summary>
    public static bool LockedMe(TaskViewKind kind) => kind is TaskViewKind.Today or TaskViewKind.Upcoming or TaskViewKind.MyTasks;

    /// <summary>The filters as they apply to a view (a locked view drops Assignee).</summary>
    public static TaskViewState Effective(TaskViewKind kind, TaskViewState s)
    {
        if (!LockedMe(kind)) return s;
        var c = s.Clone();
        c.Assignee = new(); c.AssigneeNot = false;
        return c;
    }

    /// <summary>"Me" is on: Assignee is exactly me.</summary>
    public static bool MeOn(TaskViewState s) => !s.AssigneeNot && s.Assignee.Count == 1 && s.Assignee.Contains("me");

    /// <summary>The Me toggle: Assignee me on, or off (other picked people go with it).</summary>
    public static void ToggleMe(TaskViewState s)
    {
        var on = !s.AssigneeNot && s.Assignee.Contains("me");
        s.Assignee = on ? new() : new() { "me" };
        s.AssigneeNot = false;
    }

    /// <summary>The active filter kinds of a view (its locked Me isn't one): the Filter button's badge and the bar's chips.</summary>
    public static IReadOnlyList<string> ActiveKinds(TaskViewKind kind, TaskViewState s) => Effective(kind, s).ActiveKinds;

    /// <summary>Same conditions (search text trimmed)? Group, sort and Completed are not filters.</summary>
    public static bool SameFilters(TaskViewState a, TaskViewState b) => FilterKey(a) == FilterKey(b);

    private static string FilterKey(TaskViewState s)
    {
        var c = s.Clone();
        c.Group = TaskGrouping.None; c.Sort = TaskSort.Due; c.Q = c.Q.Trim();
        return SavedViewRules.ToQueryJson(c);
    }

    /// <summary>Everything that makes the list look the way it does is the same (filters, search, group, sort, Completed).</summary>
    public static bool SameSetup(TaskViewState a, TaskViewState b) => a.Group == b.Group && a.Sort == b.Sort && a.ShowCompleted == b.ShowCompleted && SameFilters(a, b);

    /// <summary>The view's open tasks before any filter (each task at most once): Today mine due today or earlier, Upcoming mine due tomorrow through 14 days,
    /// My Tasks mine, All tasks and Team everything.</summary>
    public static IReadOnlyList<TaskFact> Base(TaskViewKind kind, IEnumerable<TaskFact> all, TaskContext ctx) => TaskViewLogic.Base(kind, all, ctx, false);

    /// <summary>The tasks that get a row of their own: a subtask without a date whose parent is listed sits under its parent instead.</summary>
    public static IReadOnlyList<TaskFact> OwnRows(IEnumerable<TaskFact> list)
    {
        var l = list.ToList();
        var shown = l.Select(t => t.Item.Id).ToHashSet();
        return l.Where(t => t.Item.ParentId is not { } p || t.Item.Dated || !shown.Contains(p)).ToList();
    }

    /// <summary>The panel's count of a built-in view: what it lists as it opens.</summary>
    public static int BaseCount(TaskViewKind kind, IEnumerable<TaskFact> all, TaskContext ctx) => OwnRows(Base(kind, all, ctx)).Count;

    /// <summary>The Tasks panel's counts (Today, My Tasks, Upcoming) and whether Today has overdue tasks.</summary>
    public static TaskCounts Counts(IEnumerable<TaskFact> all, TaskContext ctx)
    {
        var l = all.ToList();
        var today = Day(ctx.Today);
        var over = Base(TaskViewKind.Today, l, ctx).Any(t => t.Due is { } d && string.CompareOrdinal(d, today) < 0);
        return new TaskCounts(BaseCount(TaskViewKind.Today, l, ctx), over, BaseCount(TaskViewKind.MyTasks, l, ctx), BaseCount(TaskViewKind.Upcoming, l, ctx));
    }

    /// <summary>The open view: its rows after the filters, the "of m" from the filters it opened with, narrowed and dirty.</summary>
    public static TaskViewModel Model(TaskViewKind kind, IEnumerable<TaskFact> all, TaskContext ctx, TaskViewState now, TaskViewState opened)
    {
        var b = Base(kind, all, ctx);
        var list = OwnRows(TaskViewLogic.Filter(b, Effective(kind, now), ctx));
        var total = OwnRows(TaskViewLogic.Filter(b, Effective(kind, opened), ctx)).Count;
        return new TaskViewModel(kind, list, total, !SameFilters(now, opened), !SameSetup(now, opened));
    }

    /// <summary>The right end of the filter bar: "9 of 21" while filters narrow the view (just the count when more than it opened with), null when not narrowed.</summary>
    public static string? CountText(TaskViewModel m)
    {
        if (!m.Narrowed) return null;
        var n = m.List.Count;
        return n <= m.Total ? $"{n} of {m.Total}" : $"{n} task{(n == 1 ? "" : "s")}";
    }

    // ---- groups ----

    /// <summary>"Wed 10 Dec": the day headings.</summary>
    public static string LongDate(DateOnly d) => d.ToString("ddd d MMM", CultureInfo.CurrentCulture);

    /// <summary>Today: Overdue (red), then Today.</summary>
    public static IReadOnlyList<TaskGroup> TodayGroups(IReadOnlyList<TaskFact> list, DateOnly today)
    {
        var t = Day(today);
        var groups = new List<TaskGroup>();
        var over = TaskViewLogic.Sorted(list.Where(x => x.Due is { } d && string.CompareOrdinal(d, t) < 0), TaskSort.Due);
        var due = TaskViewLogic.Sorted(list.Where(x => x.Due == t), TaskSort.Due);
        if (over.Count > 0) groups.Add(Group("Overdue", over, overdue: true, key: "overdue"));
        if (due.Count > 0) groups.Add(Group("Today · " + LongDate(today), due, key: t));
        return groups;
    }

    /// <summary>The days Upcoming covers: tomorrow … today + 14.</summary>
    public static IReadOnlyList<DateOnly> UpcomingDates(DateOnly today) => Enumerable.Range(1, UpcomingDays).Select(today.AddDays).ToList();

    /// <summary>Upcoming: one group per day that has tasks ("Tomorrow", then "Wed 10 Dec"), keyed by the day.</summary>
    public static IReadOnlyList<TaskGroup> UpcomingGroups(IReadOnlyList<TaskFact> list, DateOnly today)
    {
        var groups = new List<TaskGroup>();
        foreach (var d in UpcomingDates(today))
        {
            var key = Day(d);
            var tasks = TaskViewLogic.Sorted(list.Where(x => x.Due == key), TaskSort.Due);
            if (tasks.Count > 0) groups.Add(Group(d == today.AddDays(1) ? "Tomorrow" : LongDate(d), tasks, key: key));
        }
        return groups;
    }

    /// <summary>Upcoming's strip: each of the 14 days with its number of tasks.</summary>
    public static IReadOnlyList<(DateOnly Day, int Count)> Strip(IReadOnlyList<TaskFact> list, DateOnly today)
    {
        var by = list.Where(t => t.Due is not null).GroupBy(t => t.Due!).ToDictionary(g => g.Key, g => g.Count());
        return UpcomingDates(today).Select(d => (d, by.GetValueOrDefault(Day(d)))).ToList();
    }

    /// <summary>Due date (undated last), then priority, then time and age: the order inside a My Tasks group.</summary>
    public static IReadOnlyList<TaskFact> ByDueThenPriority(IEnumerable<TaskFact> list) => list
        .Select((t, i) => (t, i))
        .OrderBy(x => x.t.Due ?? "9999", StringComparer.Ordinal).ThenBy(x => x.t.Priority).ThenBy(x => x.t.DueTime ?? "99", StringComparer.Ordinal)
        .ThenBy(x => x.t.CreatedAt, StringComparer.Ordinal).ThenBy(x => x.i).Select(x => x.t).ToList();

    /// <summary>My Tasks: by workspace (in the given order), then by notebook › page (by name), the tasks on no page last ("Standalone"). Each group names its
    /// workspace (<see cref="TaskGroup.Workspace"/>: a heading above its first group when several workspaces are listed).</summary>
    public static IReadOnlyList<TaskGroup> PlaceGroups(IReadOnlyList<TaskFact> list, IReadOnlyList<WorkspaceInfo> workspaces, Func<string, PlaceInfo> place, TaskSort sort)
    {
        var rank = workspaces.Select((w, i) => (w.Id, i)).ToDictionary(x => x.Id, x => x.i);
        var names = workspaces.ToDictionary(w => w.Id, w => w.Name);
        var blocks = new Dictionary<string, (int Ws, string WsId, int Kind, string Label, List<TaskFact> Tasks)>();
        foreach (var t in list)
        {
            var ws = t.WorkspaceId ?? "";
            var p = t.PageId is { } pid ? place(pid) : null;
            var known = p?.Title is not null;
            var key = ws + ":" + (known ? t.PageId : t.PageId is not null ? "~page" : "~none");
            if (!blocks.TryGetValue(key, out var b))
            {
                var label = known ? (p!.Notebook is { Length: > 0 } nb ? nb + " › " : "") + (p.Title!.Length == 0 ? "Untitled" : p.Title) : t.PageId is not null ? "Other pages" : "Standalone";
                blocks[key] = b = (rank.GetValueOrDefault(ws, 1_000_000), ws, known ? 0 : t.PageId is not null ? 1 : 2, label, new List<TaskFact>());
            }
            b.Tasks.Add(t);
        }
        return blocks.OrderBy(kv => kv.Value.Ws).ThenBy(kv => kv.Value.WsId, StringComparer.Ordinal).ThenBy(kv => kv.Value.Kind)
            .ThenBy(kv => kv.Value.Label.ToLowerInvariant(), StringComparer.Ordinal).ThenBy(kv => kv.Key, StringComparer.Ordinal)
            .Select(kv =>
            {
                var v = kv.Value;
                var tasks = sort == TaskSort.Due ? ByDueThenPriority(v.Tasks) : TaskViewLogic.Sorted(v.Tasks, sort);
                return Group(v.Label, tasks, key: kv.Key) with { Workspace = names.GetValueOrDefault(v.WsId) ?? (v.WsId.Length == 0 ? null : "Shared with you") };
            }).ToList();
    }

    /// <summary>The groups a view shows: Today and Upcoming have their own date groups when grouped by due date; My Tasks' places; the rest by the chosen key.
    /// Grouped by assignee or team, each header carries "7 open · 2 overdue · 3 done this week" over <paramref name="everything"/> (open and done).</summary>
    public static IReadOnlyList<TaskGroup> Groups(TaskViewKind kind, IReadOnlyList<TaskFact> list, TaskViewState s, TaskContext ctx,
        IReadOnlyList<WorkspaceInfo> workspaces, Func<string, PlaceInfo> place, IReadOnlyList<TaskFact> everything)
    {
        IReadOnlyList<TaskGroup> groups;
        IReadOnlyList<TaskGroup> Sorted(IReadOnlyList<TaskGroup> gs) =>
            s.Sort == TaskSort.Due ? gs : gs.Select(g => g with { Tasks = Resort(g.Tasks, list, s.Sort) }).ToList();
        if (s.Group == TaskGrouping.Due && kind == TaskViewKind.Today) groups = Sorted(TodayGroups(list, ctx.Today));
        else if (s.Group == TaskGrouping.Due && kind == TaskViewKind.Upcoming) groups = Sorted(UpcomingGroups(list, ctx.Today));
        else if (s.Group == TaskGrouping.Place) groups = PlaceGroups(list, workspaces, place, s.Sort);
        else groups = TaskViewLogic.Grouped(list, s.Group, s.Sort, ctx);
        if (s.Group is TaskGrouping.Assignee or TaskGrouping.Team)
            groups = groups.Select(g =>
            {
                var scoped = s.Group == TaskGrouping.Assignee
                    ? everything.Where(t => t.AssigneeId == (g.Key is { Length: > 0 } k ? k : null))
                    : everything.Where(t => t.TeamId == (g.Key is { Length: > 0 } k ? k : null));
                var (open, over, done) = TaskViewLogic.PersonStats(scoped, ctx);
                return g with { Note = StatsNote(open, over, done), NoteDanger = over > 0 };
            }).ToList();
        return groups;
    }

    private static IReadOnlyList<TaskItem> Resort(IReadOnlyList<TaskItem> items, IReadOnlyList<TaskFact> facts, TaskSort sort)
    {
        var ids = items.Select(i => i.Id).ToHashSet();
        return TaskViewLogic.Sorted(facts.Where(f => ids.Contains(f.Item.Id)), sort).Select(f => f.Item).ToList();
    }

    /// <summary>"7 open · 2 overdue · 3 done this week" (no overdue part when there are none).</summary>
    public static string StatsNote(int open, int overdue, int done) => $"{open} open{(overdue > 0 ? $" · {overdue} overdue" : "")} · {done} done this week";

    private static TaskGroup Group(string title, IReadOnlyList<TaskFact> tasks, bool overdue = false, string? key = null) =>
        new(title, tasks.Count, overdue, tasks.Select(t => t.Item).ToList(), key);

    // ---- completed ----

    private static DateOnly? DoneDay(TaskFact t) =>
        t.CompletedAt is { } c && DateTimeOffset.TryParse(c, Inv, DateTimeStyles.AssumeUniversal, out var o) ? DateOnly.FromDateTime(o.LocalDateTime) : null;

    /// <summary>The finished tasks that belong to a view (its Completed section, or Status: Completed), newest first: Today what I finished today, Upcoming mine due
    /// in its window, My Tasks mine, the rest everything; then the view's filters.</summary>
    public static IReadOnlyList<TaskFact> Completed(TaskViewKind kind, IEnumerable<TaskFact> all, TaskViewState s, TaskContext ctx)
    {
        bool Mine(TaskFact t) => t.AssigneeId is not null && t.AssigneeId == ctx.Me;
        var first = Day(ctx.Today.AddDays(1)); var last = Day(ctx.Today.AddDays(UpcomingDays));
        Func<TaskFact, bool> fits = kind switch
        {
            TaskViewKind.Today => t => Mine(t) && DoneDay(t) == ctx.Today,
            TaskViewKind.Upcoming => t => Mine(t) && t.Due is { } d && string.CompareOrdinal(d, first) >= 0 && string.CompareOrdinal(d, last) <= 0,
            TaskViewKind.MyTasks => Mine,
            _ => _ => true,
        };
        var done = all.Where(t => t.Done).Where(fits);
        return TaskViewLogic.Filter(done, Effective(kind, s), ctx).OrderByDescending(t => t.CompletedAt ?? "", StringComparer.Ordinal).ToList();
    }

    /// <summary>Finished tasks by the day they were finished: "Today", "Yesterday", then "Wed 10 Dec" (Status: Completed).</summary>
    public static IReadOnlyList<TaskGroup> CompletedGroups(IReadOnlyList<TaskFact> done, DateOnly today)
    {
        var groups = new List<TaskGroup>();
        foreach (var g in done.GroupBy(t => DoneDay(t)))
        {
            var title = g.Key is not { } d ? "Earlier" : d == today ? "Today" : d == today.AddDays(-1) ? "Yesterday" : LongDate(d);
            groups.Add(Group(title, g.ToList(), key: "done:" + (g.Key is { } k ? Day(k) : "")));
        }
        return groups;
    }

    // ---- empty states, header words ----

    /// <summary>The empty view (tasks-page.md §4.8): filtered to zero says what hides how many; the workspace chips leaving everything out say so; else the view's own.</summary>
    public static EmptyLook Empty(TaskViewModel m, IReadOnlyList<string> words, string q, IReadOnlyList<string> chipNames, bool chipsHideAll, bool canEdit)
    {
        if (m.Narrowed && m.Total > 0)
        {
            var query = q.Trim();
            var what = words.Count > 0 ? words[0] + (words.Count > 1 ? $" and {words.Count - 1} more filter{(words.Count > 2 ? "s" : "")}" : "")
                : query.Length > 0 ? $"Searching “{query}”" : "These filters";
            var one = words.Count == 1 || (words.Count == 0 && query.Length > 0);
            return new EmptyLook(null, "No tasks match", $"{what} {(one ? "hides" : "hide")} {m.Total} task{(m.Total == 1 ? "" : "s")}.", EmptyAction.Reset);
        }
        if (m.Narrowed) return new EmptyLook(null, "No tasks match", null, EmptyAction.Reset);
        if (chipsHideAll) return new EmptyLook(null, "Nothing in " + (chipNames.Count > 0 ? string.Join(", ", chipNames) : "these workspaces"), "Tasks in your other workspaces are hidden.", EmptyAction.AllWorkspaces);
        var add = canEdit ? EmptyAction.NewTask : EmptyAction.None;
        return m.Base switch
        {
            TaskViewKind.Today => new EmptyLook("☀️", "All clear for today", "Nothing due today or overdue.", EmptyAction.PlanAhead),
            TaskViewKind.Upcoming => new EmptyLook("📅", "Nothing scheduled", "Your tasks due from tomorrow through the next two weeks show here.", add),
            TaskViewKind.MyTasks => new EmptyLook("📥", "Nothing assigned to you", null, add),
            _ => new EmptyLook("✅", "No tasks yet", "Add one here, or type [] on any page.", add),
        };
    }

    /// <summary>Today's progress beside the title: "3 done · 5 left · 🔥 4 days" (no streak part without one).</summary>
    public static string ProgressLine(int done, int left, int streak) => $"{done} done · {left} left" + (streak > 0 ? $" · 🔥 {streak} day{(streak == 1 ? "" : "s")}" : "");

    public static string Label(TaskViewKind k) => k switch
    {
        TaskViewKind.Today => "Today", TaskViewKind.MyTasks => "My Tasks", TaskViewKind.Upcoming => "Upcoming", TaskViewKind.All => "All tasks", _ => "Team",
    };

    /// <summary>The subtitle under a built-in view's title (the web's SUBTITLES); <paramref name="across"/>: several workspaces are listed.</summary>
    public static string Subtitle(TaskViewKind k, bool across) => k switch
    {
        TaskViewKind.Today => "What to do now: overdue and due today, assigned to you.",
        TaskViewKind.MyTasks => across ? "Everything that’s yours, by workspace and page, dated or not." : "Everything that’s yours, by notebook and page, dated or not.",
        TaskViewKind.Upcoming => "What’s coming: your tasks due from tomorrow through the next two weeks.",
        TaskViewKind.All => across ? "Every task across your workspaces." : "Every task in the workspace.",
        _ => across ? "Who’s working on what across your workspaces." : "Who’s working on what across the workspace.",
    };

    /// <summary>A saved view's subtitle: "Saved view · My Tasks, Work, Tags: Urgent, “launch”".</summary>
    public static string SavedSubtitle(TaskViewKind k, IEnumerable<string> workspaces, IEnumerable<string> words, string q) =>
        "Saved view · " + string.Join(", ", new[] { Label(k) }.Concat(workspaces).Concat(words).Concat(q.Trim().Length > 0 ? new[] { "“" + q.Trim() + "”" } : Array.Empty<string>()));

    // ---- the ribbon and keys ----

    /// <summary>What the ribbon's actions apply to: the selection, else the focused row, else nothing.</summary>
    public static IReadOnlyList<string> Targets(IEnumerable<string> selected, string? cursor)
    {
        var s = selected.ToList();
        return s.Count > 0 ? s : cursor is not null ? new[] { cursor } : Array.Empty<string>();
    }

    /// <summary>Tab: the row above the first target that isn't itself a target (null: none, or it is one of the targets' own subtasks' parent already).</summary>
    public static string? RowAbove(IReadOnlyList<string> order, IReadOnlyCollection<string> targets)
    {
        var first = -1;
        for (var i = 0; i < order.Count; i++) if (targets.Contains(order[i])) { first = i; break; }
        for (var i = first - 1; i >= 0; i--) if (!targets.Contains(order[i])) return order[i];
        return null;
    }

    /// <summary>The rows of the group the row is in (Shift+G).</summary>
    public static IReadOnlyList<string> GroupOf(IEnumerable<IReadOnlyList<string>> groups, string id) => groups.FirstOrDefault(g => g.Contains(id)) ?? Array.Empty<string>();

    /// <summary>The tags every target has (the Tags menu ticks them).</summary>
    public static IReadOnlyList<string> CommonTags(IEnumerable<IReadOnlyList<string>> tagLists)
    {
        HashSet<string>? common = null;
        foreach (var l in tagLists) { if (common is null) common = l.ToHashSet(); else common.IntersectWith(l); }
        return common?.OrderBy(x => x, StringComparer.Ordinal).ToList() ?? new List<string>();
    }

    /// <summary>A tag ticked or unticked in the bulk Tags menu, applied to one task: what was added goes on, what was removed comes off, its other tags stay.</summary>
    public static string[] NextTags(IEnumerable<string> own, IEnumerable<string> before, IEnumerable<string> after)
    {
        var b = before.ToHashSet(); var a = after.ToHashSet();
        var next = own.Where(t => !(b.Contains(t) && !a.Contains(t))).ToList();
        foreach (var t in a) if (!b.Contains(t) && !next.Contains(t)) next.Add(t);
        return next.ToArray();
    }

    // ---- saved views ----

    /// <summary>May the signed-in user save over this view? Their own; a shared one only as owner or admin.</summary>
    public static bool CanSaveOver(SavedView v, string? me, string? role) => v.OwnerId == me || (v.Shared && role is "owner" or "admin");

    /// <summary>The saved view's remembered workspace chips differ from the chips now.</summary>
    public static bool ChipsChanged(IReadOnlyList<string>? saved, IReadOnlyList<string> chips) =>
        saved is not null && (saved.Count != chips.Count || saved.Any(w => !chips.Contains(w)));

    /// <summary>A position between two neighbours (or before the first / after the last) for a view moved to <paramref name="index"/> among <paramref name="siblings"/>.</summary>
    public static double PositionAt(IReadOnlyList<double> siblings, int index)
    {
        if (siblings.Count == 0) return 1;
        if (index <= 0) return siblings[0] - 1;
        if (index >= siblings.Count) return siblings[^1] + 1;
        return (siblings[index - 1] + siblings[index]) / 2;
    }

    /// <summary>Move up (-1) or down (+1) in the list: the view's new position, or null when it can't move.</summary>
    public static double? MovedPosition(IReadOnlyList<SavedView> ordered, string id, int delta)
    {
        var from = -1;
        for (var i = 0; i < ordered.Count; i++) if (ordered[i].Id == id) from = i;
        if (from < 0) return null;
        var sibs = ordered.Where(v => v.Id != id).Select(v => v.Position).ToList();
        var index = from + delta;
        if (index < 0 || index > sibs.Count || index == from) return null;
        return PositionAt(sibs, index);
    }

    /// <summary>Dropped on <paramref name="target"/> (before it, or after with <paramref name="after"/>): the view's new position, or null.</summary>
    public static double? DroppedPosition(IReadOnlyList<SavedView> ordered, string id, string target, bool after)
    {
        if (id == target || ordered.All(v => v.Id != id)) return null;
        var sibs = ordered.Where(v => v.Id != id).ToList();
        var t = sibs.FindIndex(v => v.Id == target);
        if (t < 0) return null;
        return PositionAt(sibs.Select(v => v.Position).ToList(), after ? t + 1 : t);
    }
}
