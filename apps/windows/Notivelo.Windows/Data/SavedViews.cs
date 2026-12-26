using System.Text.Json;

namespace Notivelo.Windows.Data;

// Saved task views, backlinks and bulk selection (left4): the plain parts. A saved view is the filters, sort and group of All tasks kept on the server; its query
// is the web's JSON ({"filters": {...}, "sort": "due", "group": "none"}, src/lib/taskViews.ts, as Apple's ViewQuery writes it). Filters the app has no control for
// (assignedBy, notebook, section, "not" picks, tagsNone) are not read from a view made on the web and are written empty. The unit tests cover this file.

/// <summary>A saved task view (tasks across workspaces: the user's, above workspaces). <see cref="Shared"/> ones are seen by everyone in
/// <see cref="SharedWorkspaceId"/> (owners and admins make them) and cover that workspace only. A personal view covers <see cref="WorkspaceIds"/> (null or
/// empty: all the user's workspaces); <see cref="ScopeGone"/>: its picked workspaces were all deleted (kept, the user picks again). <see cref="Calendar"/>: it
/// shows as a calendar (<see cref="CalendarMode"/> "week" or "month"). <see cref="CanEdit"/>: the server's answer (null: worked out on the device).</summary>
public sealed record SavedView(string Id, string Name, string QueryJson, bool Shared, string OwnerId, double Position,
    IReadOnlyList<string>? WorkspaceIds = null, string? SharedWorkspaceId = null, bool ScopeGone = false, bool Calendar = false, string? CalendarMode = null, bool? CanEdit = null);

/// <summary>A page that links to the open page with a [[link]] (newest edit first).</summary>
public sealed record BacklinkItem(string PageId, string Title, string? Icon, string Where, string Updated);

public static class SavedViewRules
{
    public const int NameMax = 60;

    /// <summary>The name a view is saved under: trimmed; null when it is empty. Longer than <see cref="NameMax"/> is cut.</summary>
    public static string? CleanName(string? raw)
    {
        var t = (raw ?? "").Trim();
        if (t.Length == 0) return null;
        return t.Length > NameMax ? t[..NameMax].TrimEnd() : t;
    }

    private static string StatusKey(TaskStatusFilter s) => s switch { TaskStatusFilter.Done => "done", TaskStatusFilter.Any => "any", _ => "open" };
    private static string DueKey(TaskDueFilter d) => d switch { TaskDueFilter.Overdue => "overdue", TaskDueFilter.Today => "today", TaskDueFilter.Week => "week", TaskDueFilter.None => "none", _ => "any" };
    private static string SortKey(TaskSort s) => s switch { TaskSort.Priority => "priority", TaskSort.Created => "created", TaskSort.Title => "title", TaskSort.Manual => "manual", _ => "due" };
    private static string GroupKey(TaskGrouping g) => g switch
    {
        TaskGrouping.Due => "due", TaskGrouping.Assignee => "assignee", TaskGrouping.Team => "team", TaskGrouping.Page => "note", TaskGrouping.Priority => "priority", TaskGrouping.Place => "place", _ => "none",
    };

    /// <summary>The web's JSON for the conditions of a task view (a fixed key order, so two equal states give the same text).</summary>
    public static string ToQueryJson(TaskViewState s)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            w.WriteStartObject("filters");
            void Values(string name, IEnumerable<string> values, bool not = false)
            {
                w.WriteStartObject(name);
                w.WriteBoolean("not", not && values.Any());
                w.WriteStartArray("values");
                foreach (var v in values.OrderBy(x => x, StringComparer.Ordinal)) w.WriteStringValue(v);
                w.WriteEndArray();
                w.WriteEndObject();
            }
            w.WriteBoolean("includeSubteams", s.IncludeSubteams);
            Values("assignedBy", s.AssignedBy, s.AssignedByNot);
            Values("assignee", s.Assignee, s.AssigneeNot);
            Values("notebookId", s.Notebooks, s.NotebookNot);
            Values("pageId", s.Pages, s.PageNot);
            Values("priority", s.Priority.Select(p => p.ToString()), s.PriorityNot);
            w.WriteString("due", DueKey(s.Due));
            w.WriteString("q", s.Q.Trim());
            Values("sectionId", s.Sections, s.SectionNot);
            Values("source", s.Source, s.SourceNot);
            w.WriteString("status", StatusKey(s.Status));
            w.WriteStartArray("tagsAny");
            foreach (var t in s.Tags.OrderBy(x => x, StringComparer.Ordinal)) w.WriteStringValue(t);
            w.WriteEndArray();
            w.WriteStartArray("tagsNone");
            foreach (var t in s.TagsNone.OrderBy(x => x, StringComparer.Ordinal)) w.WriteStringValue(t);
            w.WriteEndArray();
            Values("teamId", s.Teams, s.TeamNot);
            w.WriteEndObject();
            w.WriteString("group", GroupKey(s.Group));
            w.WriteBoolean("showCompleted", s.ShowCompleted);
            w.WriteString("sort", SortKey(s.Sort));
            w.WriteEndObject();
        }
        return System.Text.Encoding.UTF8.GetString(ms.ToArray());
    }

    /// <summary>The query a view is saved with: <see cref="ToQueryJson"/> plus the base it opens on ("all": views open on All tasks) and, with a manual
    /// sort, the <c>order</c> (task ids, at most <see cref="OrderMax"/>). Design §5: the Windows query no longer drops them.</summary>
    public static string ToSaveJson(TaskViewState s, IReadOnlyList<string>? order = null, string baseKey = "all")
    {
        var root = System.Text.Json.Nodes.JsonNode.Parse(ToQueryJson(s))!.AsObject();
        root["base"] = baseKey;
        if (s.Sort == TaskSort.Manual && order is { Count: > 0 })
        {
            var arr = new System.Text.Json.Nodes.JsonArray();
            foreach (var id in order.Distinct().Take(OrderMax)) arr.Add(id);
            root["order"] = arr;
        }
        return root.ToJsonString();
    }

    /// <summary>The view a saved query opens on (its <c>base</c>; the web's setupFromQuery). "team" opens on All tasks: the same tasks, and the Team view here is a page of
    /// people without conditions.</summary>
    public static TaskViewKind BaseOf(string? queryJson) => BaseKeyOf(queryJson) switch { "today" => TaskViewKind.Today, "upcoming" => TaskViewKind.Upcoming, "my" => TaskViewKind.MyTasks, _ => TaskViewKind.All };

    /// <summary>The <c>base</c> as it is saved ("all" when it is missing or not known).</summary>
    public static string BaseKeyOf(string? queryJson)
    {
        if (string.IsNullOrWhiteSpace(queryJson)) return "all";
        try
        {
            using var doc = JsonDocument.Parse(queryJson);
            return doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("base", out var b) && b.ValueKind == JsonValueKind.String
                && b.GetString() is "today" or "upcoming" or "my" or "team" ? doc.RootElement.GetProperty("base").GetString()! : "all";
        }
        catch (JsonException) { return "all"; }
    }

    /// <summary>The <c>base</c> a view of the list is saved with.</summary>
    public static string BaseKey(TaskViewKind view) => view switch { TaskViewKind.Today => "today", TaskViewKind.Upcoming => "upcoming", TaskViewKind.MyTasks => "my", TaskViewKind.Team => "team", _ => "all" };

    /// <summary>The conditions a saved query holds; without a <c>group</c> it groups as its base does; anything unreadable is left at the plain All tasks (no filters, sort by date, no groups).</summary>
    public static TaskViewState FromQueryJson(string? json)
    {
        var s = new TaskViewState { Group = TaskGrouping.None };
        if (string.IsNullOrWhiteSpace(json)) return s;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return s;
            if (root.TryGetProperty("filters", out var f) && f.ValueKind == JsonValueKind.Object)
            {
                List<string> Pick(string key)
                {
                    if (!f.TryGetProperty(key, out var e)) return new();
                    if (e.ValueKind == JsonValueKind.String) return e.GetString() is { } str && str != "any" ? new() { str } : new();
                    if (e.ValueKind == JsonValueKind.Object && e.TryGetProperty("values", out var v) && v.ValueKind == JsonValueKind.Array)
                        return v.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToList();
                    return new();
                }
                bool NotOf(string key) => f.TryGetProperty(key, out var e) && e.ValueKind == JsonValueKind.Object && e.TryGetProperty("not", out var n) && n.ValueKind == JsonValueKind.True;
                s.Assignee = Pick("assignee").ToHashSet();
                s.Pages = Pick("pageId").ToHashSet(); s.PageNot = NotOf("pageId");
                s.AssignedBy = Pick("assignedBy").ToHashSet(); s.AssignedByNot = NotOf("assignedBy");
                s.AssigneeNot = NotOf("assignee"); s.PriorityNot = NotOf("priority"); s.TeamNot = NotOf("teamId"); s.SourceNot = NotOf("source"); s.NotebookNot = NotOf("notebookId"); s.Notebooks = Pick("notebookId").ToHashSet(); s.SectionNot = NotOf("sectionId"); s.Sections = Pick("sectionId").ToHashSet();
                s.Priority = Pick("priority").Select(p => int.TryParse(p, out var n) ? n : 0).Where(n => n is >= 1 and <= 4).ToHashSet();
                s.Source = Pick("source").Where(x => x is "notes" or "standalone").ToHashSet();
                s.Teams = Pick("teamId").ToHashSet();
                if (f.TryGetProperty("tagsAny", out var ta) && ta.ValueKind == JsonValueKind.Array) s.Tags = ta.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToHashSet();
                if (f.TryGetProperty("tagsNone", out var tn) && tn.ValueKind == JsonValueKind.Array) s.TagsNone = tn.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToHashSet();
                if (f.TryGetProperty("includeSubteams", out var sub) && sub.ValueKind is JsonValueKind.True or JsonValueKind.False) s.IncludeSubteams = sub.GetBoolean();
                if (f.TryGetProperty("q", out var q) && q.ValueKind == JsonValueKind.String && (q.GetString() ?? "").Length <= 200) s.Q = (q.GetString() ?? "").Trim();
                if (f.TryGetProperty("due", out var due) && due.ValueKind == JsonValueKind.String)
                    s.Due = due.GetString() switch { "overdue" => TaskDueFilter.Overdue, "today" => TaskDueFilter.Today, "week" => TaskDueFilter.Week, "none" => TaskDueFilter.None, _ => TaskDueFilter.Any };
                if (f.TryGetProperty("status", out var st) && st.ValueKind == JsonValueKind.String)
                    s.Status = st.GetString() switch { "done" => TaskStatusFilter.Done, "any" => TaskStatusFilter.Any, _ => TaskStatusFilter.Open };
            }
            s.Group = TaskViewState.Defaults(BaseKeyOf(json) == "team" ? TaskViewKind.Team : BaseOf(json)).Group;
            if (root.TryGetProperty("sort", out var so) && so.ValueKind == JsonValueKind.String)
                s.Sort = so.GetString() switch { "priority" => TaskSort.Priority, "created" => TaskSort.Created, "title" => TaskSort.Title, "manual" => TaskSort.Manual, _ => TaskSort.Due };
            if (root.TryGetProperty("group", out var g) && g.ValueKind == JsonValueKind.String)
                s.Group = g.GetString() switch
                {
                    "due" => TaskGrouping.Due, "assignee" => TaskGrouping.Assignee, "team" => TaskGrouping.Team, "note" => TaskGrouping.Page, "priority" => TaskGrouping.Priority, "place" => TaskGrouping.Place, _ => TaskGrouping.None,
                };
            if (root.TryGetProperty("showCompleted", out var sc) && sc.ValueKind == JsonValueKind.True) s.ShowCompleted = true;
        }
        catch (JsonException) { return new TaskViewState { Group = TaskGrouping.None }; }
        return s;
    }

    /// <summary>Copy the conditions of <paramref name="from"/> onto <paramref name="to"/> (opening a saved view on All tasks).</summary>
    public static void Apply(TaskViewState from, TaskViewState to)
    {
        to.Pages = new(from.Pages); to.PageNot = from.PageNot;
        to.AssignedBy = new(from.AssignedBy); to.AssignedByNot = from.AssignedByNot;
        to.AssigneeNot = from.AssigneeNot; to.PriorityNot = from.PriorityNot; to.TeamNot = from.TeamNot; to.SourceNot = from.SourceNot; to.Notebooks = new(from.Notebooks); to.NotebookNot = from.NotebookNot; to.Sections = new(from.Sections); to.SectionNot = from.SectionNot; to.Status = from.Status; to.Assignee = new(from.Assignee); to.Tags = new(from.Tags); to.TagsNone = new(from.TagsNone); to.Teams = new(from.Teams); to.Priority = new(from.Priority);
        to.Due = from.Due; to.Source = new(from.Source); to.IncludeSubteams = from.IncludeSubteams; to.Q = from.Q; to.Sort = from.Sort; to.Group = from.Group; to.ShowCompleted = from.ShowCompleted;
        to.UpcomingEveryone = false; to.TeamFocus = null;
    }

    /// <summary>Whether the conditions are the same as a saved query's (the saved view All tasks is showing).</summary>
    public static bool Same(TaskViewState state, string queryJson) => ToQueryJson(state) == ToQueryJson(FromQueryJson(queryJson));

    /// <summary>The saved view whose conditions are exactly <paramref name="state"/> (null: none, or the state is the plain list).</summary>
    public static SavedView? Matching(IEnumerable<SavedView> views, TaskViewState state)
    {
        var plain = ToQueryJson(new TaskViewState { Group = TaskGrouping.None });
        var now = ToQueryJson(state);
        if (now == plain) return null;
        return views.FirstOrDefault(v => BaseOf(v.QueryJson) == TaskViewKind.All && ToQueryJson(FromQueryJson(v.QueryJson)) == now);   // the others open on their own view
    }

    /// <summary>The saved view the list shows once its sort was switched to Manual on a view the person may not change (its order is then kept on this device):
    /// the conditions are the same as the view's apart from the sort.</summary>
    public static SavedView? MatchingButSort(IEnumerable<SavedView> views, TaskViewState state)
    {
        var plain = ToQueryJson(new TaskViewState { Group = TaskGrouping.None });
        string Unsorted(TaskViewState s) { var was = s.Sort; s.Sort = TaskSort.Due; var j = ToQueryJson(s); s.Sort = was; return j; }
        var now = Unsorted(state);
        if (now == plain) return null;
        return views.FirstOrDefault(v => BaseOf(v.QueryJson) == TaskViewKind.All && Unsorted(FromQueryJson(v.QueryJson)) == now);
    }

    /// <summary>Most task ids a view's manual order holds (the server's limit).</summary>
    public const int OrderMax = 1500;

    /// <summary>The manual order kept in a saved query (<c>order</c>: task ids); null when it has none.</summary>
    public static List<string>? OrderOf(string? queryJson)
    {
        if (string.IsNullOrWhiteSpace(queryJson)) return null;
        try
        {
            using var doc = JsonDocument.Parse(queryJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object || !doc.RootElement.TryGetProperty("order", out var o) || o.ValueKind != JsonValueKind.Array) return null;
            return o.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).Distinct().Take(OrderMax).ToList();
        }
        catch (JsonException) { return null; }
    }

    /// <summary>The stored query with sort "manual" and the new <c>order</c> (at most <see cref="OrderMax"/> ids). Every other field is kept as it is, also the
    /// ones this app doesn't know (filters, base, layout, showCompleted ...).</summary>
    public static string WithManualOrder(string? queryJson, IEnumerable<string> order)
    {
        System.Text.Json.Nodes.JsonObject root;
        try { root = System.Text.Json.Nodes.JsonNode.Parse(string.IsNullOrWhiteSpace(queryJson) ? "{}" : queryJson) as System.Text.Json.Nodes.JsonObject ?? new(); }
        catch (JsonException) { root = new(); }
        root["sort"] = "manual";
        var arr = new System.Text.Json.Nodes.JsonArray();
        foreach (var id in order.Distinct().Take(OrderMax)) arr.Add(id);
        root["order"] = arr;
        return root.ToJsonString();
    }

    /// <summary>The person may change the view: their own, or a shared one when they are a workspace owner or admin.</summary>
    public static bool CanChange(SavedView v, string? me, string? role) => v.OwnerId == me || v.Shared && role is "owner" or "admin";

    /// <summary>The views in the order the menus list them: the person's own, then shared ones, each by position then name.</summary>
    public static IReadOnlyList<SavedView> Ordered(IEnumerable<SavedView> views, string? me) =>
        views.OrderBy(v => v.OwnerId == me ? 0 : 1).ThenBy(v => v.Position).ThenBy(v => v.Name, StringComparer.CurrentCultureIgnoreCase).ToList();

    /// <summary>A name that is not taken yet: "Name", then "Name 2", "Name 3"...</summary>
    public static string FreeName(IEnumerable<SavedView> views, string wanted)
    {
        var names = views.Select(v => v.Name).ToHashSet(StringComparer.CurrentCultureIgnoreCase);
        if (!names.Contains(wanted)) return wanted;
        for (var i = 2; ; i++) { var n = wanted + " " + i; if (!names.Contains(n)) return n; }
    }

    /// <summary>A short line for a view's conditions: "2 filters · by Priority".</summary>
    public static string Describe(TaskViewState s)
    {
        var parts = new List<string>();
        var n = s.ActiveKinds.Count + (s.Q.Trim().Length > 0 ? 1 : 0);
        if (n > 0) parts.Add(n + (n == 1 ? " filter" : " filters"));
        if (s.Group != TaskGrouping.None) parts.Add("by " + TaskViewState.GroupLabel(s.Group));
        if (s.Sort != TaskSort.Due) parts.Add("sorted by " + TaskViewState.SortLabel(s.Sort).ToLowerInvariant());
        return parts.Count == 0 ? "All tasks" : string.Join(" · ", parts);
    }
}

/// <summary>Bulk selection of task rows (the web's selection.ts): ids, the anchor of a Shift range, the row the keyboard is on.</summary>
public sealed class TaskSelection
{
    private readonly HashSet<string> _ids = new();
    public IReadOnlyCollection<string> Ids => _ids;
    public int Count => _ids.Count;
    public bool Active { get; private set; }
    public string? Anchor { get; private set; }
    /// <summary>The row the keyboard is on (a task id).</summary>
    public string? Cursor { get; set; }

    public bool Contains(string id) => _ids.Contains(id);

    /// <summary>Selecting begins (a Ctrl or Shift click, the keys): rows then toggle instead of opening.</summary>
    public void Begin() => Active = true;

    /// <summary>"Select tasks" mode (the ribbon's Select tasks, the list's Select): it stays on after an action and ends only with Done or Esc (the note's select mode).</summary>
    public bool Sticky { get; private set; }

    public void BeginSticky() { Active = true; Sticky = true; }

    /// <summary>After a bulk action: the picks are let go; in "Select tasks" mode the mode stays (nothing picked), otherwise selecting ends.</summary>
    public void AfterAction()
    {
        if (!Sticky) { Clear(); return; }
        _ids.Clear(); Anchor = null;
    }

    public void Toggle(string id) { if (!_ids.Remove(id)) _ids.Add(id); Anchor = id; Cursor = id; Active = true; }

    /// <summary>Select every row from the anchor to <paramref name="id"/> in <paramref name="order"/> (on-screen order), keeping what was selected.</summary>
    public void ExtendTo(string id, IReadOnlyList<string> order)
    {
        var a = Anchor is null ? -1 : IndexOf(order, Anchor);
        var b = IndexOf(order, id);
        if (a < 0 || b < 0) { Toggle(id); return; }
        for (var i = Math.Min(a, b); i <= Math.Max(a, b); i++) _ids.Add(order[i]);
        Cursor = id; Active = true;
    }

    private static int IndexOf(IReadOnlyList<string> l, string id) { for (var i = 0; i < l.Count; i++) if (l[i] == id) return i; return -1; }

    public void SelectAll(IEnumerable<string> order) { foreach (var i in order) _ids.Add(i); Active = true; }

    /// <summary>Shift+G (the web's toggleMany): every row of <paramref name="group"/> is picked; when they all were, they are let go.</summary>
    public void ToggleMany(IReadOnlyCollection<string> group)
    {
        if (group.Count == 0) return;
        if (group.All(_ids.Contains)) foreach (var i in group) _ids.Remove(i);
        else foreach (var i in group) _ids.Add(i);
        Active = true;
    }

    public void Clear() { _ids.Clear(); Anchor = null; Cursor = null; Active = false; Sticky = false; }

    /// <summary>Forget ids that are no longer listed (a filter changed, a task was deleted).</summary>
    public void Prune(IEnumerable<string> shown)
    {
        var live = shown.ToHashSet();
        _ids.RemoveWhere(i => !live.Contains(i));
        if (Anchor is not null && !live.Contains(Anchor)) Anchor = null;
        if (Cursor is not null && !live.Contains(Cursor)) Cursor = null;
    }

    /// <summary>Move the keyboard's row by <paramref name="step"/> in <paramref name="order"/> (clamped); with <paramref name="extend"/> the rows between the anchor and the new row are selected.</summary>
    public string? Step(IReadOnlyList<string> order, int step, bool extend)
    {
        if (order.Count == 0) return null;
        var at = Cursor is null ? -1 : IndexOf(order, Cursor);
        var next = at < 0 ? (step > 0 ? 0 : order.Count - 1) : Math.Clamp(at + step, 0, order.Count - 1);
        var id = order[next];
        if (extend)
        {
            if (Anchor is null) { Anchor = Cursor ?? id; _ids.Add(Anchor); }
            ExtendTo(id, order);
        }
        else Cursor = id;
        return id;
    }
}

/// <summary>The dates the bulk bar offers (yyyy-MM-dd from <paramref name="today"/>).</summary>
public static class BulkRules
{
    public static string Day(DateOnly today, int add) => today.AddDays(add).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>All the picked tasks are done (the first button then reopens them).</summary>
    public static bool AllDone(IEnumerable<TaskItem> picked) { var l = picked.ToList(); return l.Count > 0 && l.All(t => t.Done); }

    public static string Said(string what, int count) => $"{what} · {count} task{(count == 1 ? "" : "s")}";

    /// <summary>The bulk bar's count (the web's NoteBulkBar): "1 task", "3 tasks".</summary>
    public static string Count(int n) => n + (n == 1 ? " task" : " tasks");

    /// <summary>"Make subtask of…": the picked tasks that go under <paramref name="parentId"/> (the web's makeSubtasks): not the parent itself, not one already under it.</summary>
    public static List<string> ForParent(IEnumerable<string> ids, string parentId, Func<string, TaskItem?> find) =>
        ids.Where(id => id != parentId && find(id)?.ParentId != parentId).ToList();

    /// <summary>The tasks "Make subtask of…" offers as the parent: open, top-level, changeable, not one of the picked; each once.</summary>
    public static List<TaskItem> Parents(IEnumerable<TaskItem> all, IReadOnlyCollection<string> picked) =>
        all.Where(t => !picked.Contains(t.Id) && t.ParentId is null && !t.Done && t.Editable).GroupBy(t => t.Id).Select(g => g.First()).ToList();

    public static string SubtaskSaid(int n, string parentTitle) => (n == 1 ? "Now a subtask" : n + " subtasks") + $" of “{(parentTitle.Length == 0 ? "a task" : parentTitle)}”";

    /// <summary>"Promote": the picked subtasks of one parent (the first picked subtask's), which become tasks of their own after its line. No parent: none.</summary>
    public static (TaskItem? Parent, List<string> Ids) Promoted(IEnumerable<string> ids, Func<string, TaskItem?> find)
    {
        var subs = ids.Select(find).Where(t => t?.ParentId is not null).Select(t => t!).ToList();
        var parent = subs.Count == 0 ? null : find(subs[0].ParentId!);
        if (parent is null) return (null, new List<string>());
        return (parent, subs.Where(t => t.ParentId == parent.Id).Select(t => t.Id).ToList());
    }

    public static string PromoteSaid(int n) => n == 1 ? "Promoted to a task of its own" : n + " subtasks promoted";

    /// <summary>The bulk bar's "Move to workspace" rows (the web's BulkActions): the workspaces the user may change tasks in, and only when there is more than one.</summary>
    public static IReadOnlyList<WorkspaceInfo> MoveWorkspaces(IEnumerable<WorkspaceInfo> all)
    {
        var l = all.Where(w => w.Role != "viewer").ToList();
        return l.Count > 1 ? l : new List<WorkspaceInfo>();
    }

    /// <summary>Of the tasks a workspace move came back with, the picked ones that moved themselves (not a subtask that went with its picked parent).</summary>
    public static List<string> MovedTops(IReadOnlyCollection<string> picked, IEnumerable<(string Id, string? ParentId)> moved) =>
        moved.Where(t => picked.Contains(t.Id) && (t.ParentId is null || !picked.Contains(t.ParentId))).Select(t => t.Id).ToList();

    public static string WorkspaceSaid(int n, string workspace) => $"Moved {Count(n)} to {workspace}";

    /// <summary>The tags every picked task has (the bulk Tags menu starts with these ticked).</summary>
    public static List<string> CommonTags(IReadOnlyList<IReadOnlyList<string>> each)
    {
        if (each.Count == 0) return new List<string>();
        var common = new List<string>(each[0]);
        foreach (var l in each.Skip(1)) common.RemoveAll(t => !l.Contains(t));
        return common;
    }

    /// <summary>A task's tags after a bulk tag change: <paramref name="added"/> join, <paramref name="removed"/> leave; the rest stay in order.</summary>
    public static string[] ChangeTags(IReadOnlyList<string> own, IEnumerable<string> added, IEnumerable<string> removed)
    {
        var gone = removed.ToHashSet();
        var l = own.Where(t => !gone.Contains(t)).ToList();
        foreach (var a in added) if (!l.Contains(a)) l.Add(a);
        return l.ToArray();
    }
}

/// <summary>What changes a task back after a <see cref="TaskPatch"/> (the bulk bar's Undo): only the fields the patch touched, from the task as it was.</summary>
public static class TaskPatches
{
    public static TaskPatch Undo(TaskPatch patch, TaskDetailItem was)
    {
        var due = patch.DueDate is not null || patch.ClearDue;
        var who = patch.AssigneeId is not null || patch.ClearAssignee;
        return new TaskPatch(
            Done: patch.Done is { } d && d != was.Done ? was.Done : null,
            Priority: patch.Priority is null ? null : was.Priority,
            DueDate: due ? was.DueDate : null, ClearDue: due && was.DueDate is null,
            AssigneeId: who ? was.AssigneeId : null, ClearAssignee: who && was.AssigneeId is null);
    }
}
