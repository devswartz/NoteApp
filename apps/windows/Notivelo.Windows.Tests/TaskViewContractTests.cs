using System.Text.Json;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The shared task-view cases (tests/contracts/task-views.json, see its README): this app must list, group, order and count as the web does.</summary>
public class TaskViewContractTests
{
    private static readonly JsonElement File = JsonDocument.Parse(System.IO.File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "task-views.json"))).RootElement;

    /// <summary>The cases every app runs (an undecided one is the web's and the server's only).</summary>
    public static IEnumerable<object[]> Cases() =>
        File.GetProperty("cases").EnumerateArray().Where(c => !c.TryGetProperty("undecided", out _)).Select(c => new object[] { c.GetProperty("id").GetString()! });

    [Theory]
    [MemberData(nameof(Cases))]
    public void Matches_the_web(string id)
    {
        var c = File.GetProperty("cases").EnumerateArray().First(x => x.GetProperty("id").GetString() == id);
        var expected = Expected(c.GetProperty("expect"));
        var actual = Answer(c);
        if (c.TryGetProperty("differs", out var d) && d.TryGetProperty("windows", out _))
            Assert.True(expected != actual, "Windows matches the web now: take \"differs.windows\" out of " + id + ".");
        else Assert.True(expected == actual, "The web:\n" + expected + "\n\nWindows:\n" + actual);
    }

    private static string Ids(IEnumerable<string> ids) => string.Join(", ", ids);
    private static string Counts(int today, int upcoming, int my, int left, int doneToday, int streak) =>
        $"today {today}, upcoming {upcoming}, my {my}, left {left}, done today {doneToday}, streak {streak}";
    private static string Text(string today, IEnumerable<string> groups, IEnumerable<string>? completed, IEnumerable<string> mine, string counts) =>
        string.Join("\n", new[] { "day " + today }.Concat(groups).Append("completed " + (completed is null ? "not shown" : Ids(completed))).Append("mine " + Ids(mine)).Append(counts));

    private static string Expected(JsonElement e)
    {
        static IEnumerable<string> Strings(JsonElement a) => a.EnumerateArray().Select(x => x.GetString()!);
        var n = e.GetProperty("counts"); int N(string k) => n.GetProperty(k).GetInt32();
        return Text(e.GetProperty("today").GetString()!, e.GetProperty("groups").EnumerateArray().Select(g => g.GetProperty("key").GetString() + ": " + Ids(Strings(g.GetProperty("ids")))),
            e.GetProperty("completed") is { ValueKind: JsonValueKind.Array } done ? Strings(done) : null, Strings(e.GetProperty("mine")),
            Counts(N("today"), N("upcoming"), N("my"), N("left"), N("doneToday"), N("streak")));
    }

    /// <summary>What this app shows for a case, put together as TasksView does (Computed, CompletedSection, _order).</summary>
    private static string Answer(JsonElement c)
    {
        var facts = Facts(c);
        var zone = TimeZoneInfo.FindSystemTimeZoneById(c.GetProperty("zone").GetString()!);
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(c.GetProperty("now").GetDateTimeOffset(), zone).DateTime);
        var ctx = Context(today, zone);
        var query = c.GetProperty("view");
        var json = query.GetRawText();
        var view = query.TryGetProperty("base", out var b) ? b.GetString() switch { "today" => TaskViewKind.Today, "upcoming" => TaskViewKind.Upcoming, "my" => TaskViewKind.MyTasks, _ => TaskViewKind.All } : TaskViewKind.All;
        var s = SavedViewRules.FromQueryJson(json);
        // Saved views open on All tasks here; for the other views only the group they open with is filled in.
        if (view != TaskViewKind.All && !query.TryGetProperty("group", out _)) s.Group = TaskViewState.Defaults(view).Group;

        var open = view == TaskViewKind.All && s.Status == TaskStatusFilter.Done ? Array.Empty<TaskFact>()
            : TaskViewLogic.Filter(TaskViewLogic.Base(view, facts, ctx), TaskViewLogic.LockedFilters(view, s), ctx);
        var groups = TaskViewLogic.Grouped(open, s.Group, s.Sort, ctx, perDay: view == TaskViewKind.Upcoming, manualOrder: SavedViewRules.OrderOf(json));
        var listed = groups.SelectMany(g => g.Tasks).Select(t => t.Id).ToHashSet();
        var rows = groups.Select(g => (Name: Name(g, s.Group, today), Ids: g.Tasks.Where(t => !NoteTaskPicks.HiddenUnderParent(t.ParentId, t.Dated, listed)).Select(t => t.Id).ToList())).Where(g => g.Ids.Count > 0);
        var done = s.ShowCompleted || s.Status != TaskStatusFilter.Open ? TaskViewLogic.Completed(view, facts, s, ctx).Select(t => t.Item.Id) : null;
        var counts = TaskViewLogic.Counts(facts, ctx); var stats = TaskViewLogic.Stats(facts, ctx);
        return Text(today.ToString("yyyy-MM-dd"), rows.Select(g => g.Name + ": " + Ids(g.Ids)), done, TaskViewLogic.Base(TaskViewKind.MyTasks, facts, ctx).Select(t => t.Item.Id),
            Counts(counts.Today, counts.Upcoming, counts.MyTasks, stats.Left, stats.DoneToday, stats.DayStreak));
    }

    /// <summary>The group's name as the cases write it.</summary>
    private static string Name(TaskGroup g, TaskGrouping by, DateOnly today) =>
        by == TaskGrouping.None ? "all" : g.IsOverdue ? "overdue" : by == TaskGrouping.Place ? g.Workspace + " / " + g.Title : g.Key!.StartsWith('~') ? "none"
        : g.Key == "0today" ? today.ToString("yyyy-MM-dd") : by is TaskGrouping.Due or TaskGrouping.Priority ? g.Key : g.Title;

    private static string? Str(JsonElement e, string key) => e.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static List<TaskFact> Facts(JsonElement c)
    {
        var defaults = File.GetProperty("taskDefaults");
        return c.GetProperty("tasks").EnumerateArray().Select(t =>
        {
            JsonElement Get(string key) => t.TryGetProperty(key, out var v) ? v : defaults.GetProperty(key);
            string? S(string key) => Get(key) is { ValueKind: JsonValueKind.String } v ? v.GetString() : null;
            var id = Str(t, "id")!; var due = S("dueDate"); var priority = Get("priority").GetInt32();
            var tags = Get("tagIds").EnumerateArray().Select(x => x.GetString()!).ToList();
            var item = new TaskItem(id, Str(t, "title") ?? id, S("status") == "done", priority >= 4 ? 0 : priority, null, DueTone.None, false, null, null, null, tags, 0, 0, ParentId: S("parentId"), Dated: due is not null);
            return new TaskFact(item, priority, due, S("dueTime"), S("assigneeId"), S("teamId"), tags, S("pageId"), S("createdAt")!, S("completedAt"), S("description") ?? "", S("assignedBy"),
                S("workspaceId"), S("createdBy"), S("completedBy"));
        }).ToList();
    }

    private static TaskContext Context(DateOnly today, TimeZoneInfo zone)
    {
        var w = File.GetProperty("world");
        List<JsonElement> List(string key) => w.GetProperty(key).EnumerateArray().ToList();
        var pages = List("pages"); var sections = List("sections"); var teams = List("teams");
        Section Sec(JsonElement s) => new(Str(s, "id")!, Str(s, "name")!, "", pages.Where(p => Str(p, "sectionId") == Str(s, "id")).Select(p => new PageSummary(Str(p, "id")!, Str(p, "title")!, 0)).ToList(),
            sections.Where(x => Str(x, "parentId") == Str(s, "id")).Select(Sec).ToList());
        var tree = new TreeIndex(List("notebooks").Select(n => new Notebook(Str(n, "id")!, Str(n, "name")!, "", "", false, sections.Where(s => Str(s, "notebookId") == Str(n, "id") && Str(s, "parentId") is null).Select(Sec).ToList())));
        return new TaskContext(Str(w, "me"), today, List("members").Select(m => new MemberInfo(Str(m, "id")!, Str(m, "name")!, "", "", "member")).ToList(),
            teams.Select(t => new TeamInfo(Str(t, "id")!, Str(t, "name")!, TaskLogic.TeamLabel(Str(t, "name")!, teams.Where(p => Str(p, "id") == Str(t, "parentId")).Select(p => Str(p, "name")).FirstOrDefault()), "", Str(t, "parentId"))).ToList(),
            id => pages.Where(p => Str(p, "id") == id).Select(p => Str(p, "title")).FirstOrDefault(), tree, List("workspaces").Select(x => (Str(x, "id")!, Str(x, "name")!)).ToList(),
            List("tags").Select(t => new TagInfo(Str(t, "id")!, Str(t, "name")!, "")).ToList(), zone);
    }
}
