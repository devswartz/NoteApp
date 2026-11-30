using Notivelo.Windows.Data;
using N = Notivelo.Native;

namespace Notivelo.Windows.Text;

/// <summary>One heading of the assignee menu: a team (or "No team"), the people listed directly under it, and how deep it nests (0 team, 1 subteam).</summary>
public sealed record AssigneeGroup(string Key, string? TeamId, string Name, int Depth, IReadOnlyList<string> Direct);

/// <summary>A starting structure for a new notebook (the web's notebookTemplates.ts): the first section replaces the "General" one every notebook starts with.</summary>
public sealed record NotebookTemplate(string Id, string Name, string NotebookName, string Description, string Icon, string Color, IReadOnlyList<TemplateSection> Sections);

public sealed record TemplateSection(string Name, string? Color, IReadOnlyList<TemplatePage> Pages);

public sealed record TemplatePage(string Title, string? Icon = null);

/// <summary>One line of a task's "From the note" text: how deep it sits, its marker (a bullet, a box, or none), the words and whether it is a ticked box. A gap is an empty line.</summary>
public sealed record NoteLine(int Depth, string Marker, string Text, bool Done, bool Gap = false);

/// <summary>What the custom repeat editor holds (the web's CustomRecurrence form).</summary>
public sealed record CustomRepeat(string Unit, int Every, IReadOnlyList<int> Days, string MonthMode, int MonthDay, int Nth, int NthDay, string Ends, string? Until, int Count, bool FromCompletion);

/// <summary>left11: pure rules for the assignee menu grouped by team, the notebook templates, the calendar drop and the custom repeat editor (no WinUI: the unit tests compile this file).</summary>
public static class Left11Rules
{
    // ---- assignee menu grouped by team (the web's lib/assigneeGroups.ts) ----

    /// <summary>People grouped by team: teams nest (a team, then its subteams), a person in two teams is listed under both, people in no team go under "No team" at the bottom.
    /// A workspace with no teams gets one group with no name (no headings). Empty teams are left out. <paramref name="teamsOf"/> gets each person's team labels ("Design", "Eng › Platform").</summary>
    public static IReadOnlyList<AssigneeGroup> GroupAssignees(IReadOnlyList<TeamDetail> teams, IReadOnlyList<(string Id, string Name)> people, out IReadOnlyDictionary<string, IReadOnlyList<string>> teamsOf)
    {
        var known = people.ToDictionary(p => p.Id, p => p);
        IReadOnlyList<string> Sorted(IEnumerable<string> ids) => ids.Distinct().Where(known.ContainsKey).OrderBy(id => known[id].Name, StringComparer.CurrentCultureIgnoreCase).ToList();
        var of = new Dictionary<string, List<string>>();
        var groups = new List<AssigneeGroup>();
        var inAny = new HashSet<string>();
        foreach (var (t, depth) in AdminRules.OrderTeams(teams))
        {
            var direct = Sorted(t.MemberIds);
            var label = depth > 0 && teams.FirstOrDefault(x => x.Id == t.ParentId) is { } parent ? parent.Name + " › " + t.Name : t.Name;
            foreach (var id in direct)
            {
                inAny.Add(id);
                if (!of.TryGetValue(id, out var l)) of[id] = l = new List<string>();
                l.Add(label);
            }
            // the web keeps a team with only its subteams' people (its heading shows, nobody under it); an empty one has nobody to pick
            var all = Sorted(t.MemberIds.Concat(teams.Where(c => c.ParentId == t.Id).SelectMany(c => c.MemberIds)));
            if (all.Count == 0) continue;
            groups.Add(new AssigneeGroup("team:" + t.Id, t.Id, t.Name, depth, direct));
        }
        var loose = Sorted(people.Where(p => !inAny.Contains(p.Id)).Select(p => p.Id));
        if (loose.Count > 0) groups.Add(new AssigneeGroup("none", null, "No team", 0, loose));
        teamsOf = of.ToDictionary(kv => kv.Key, kv => (IReadOnlyList<string>)kv.Value);
        // with no team headings at all, a "No team" heading over everyone says nothing
        if (groups.Count == 1 && groups[0].TeamId is null) return new[] { groups[0] with { Name = "" } };
        return groups;
    }

    /// <summary>The task's own team (and its subteams) first, the rest in order.</summary>
    public static IReadOnlyList<AssigneeGroup> OwnTeamFirst(IReadOnlyList<AssigneeGroup> groups, IReadOnlyList<TeamDetail> teams, string? teamId)
    {
        if (teamId is null) return groups;
        bool Own(AssigneeGroup g) => g.TeamId == teamId || (g.TeamId is not null && teams.FirstOrDefault(t => t.Id == g.TeamId)?.ParentId == teamId);
        return groups.Where(Own).Concat(groups.Where(g => !Own(g))).ToList();
    }

    // ---- notebook templates (the web's shell/notebookTemplates.ts) ----

    public static readonly IReadOnlyList<NotebookTemplate> NotebookTemplates = new NotebookTemplate[]
    {
        new("blank", "Blank", "", "One section, one empty page", "📄", "#6366f1", new[] { new TemplateSection("General", null, new[] { new TemplatePage("") }) }),
        new("personal", "Personal", "Personal", "Journal, ideas and a reading list", "🌱", "#10b981", new[]
        {
            new TemplateSection("Journal", "#10b981", new[] { new TemplatePage("Journal", "📓") }),
            new TemplateSection("Ideas", "#f59e0b", new[] { new TemplatePage("Ideas", "💡") }),
            new TemplateSection("Reading", "#0ea5e9", new[] { new TemplatePage("Reading list", "📚") }),
        }),
        new("project", "Team project", "Project", "Brief, meeting notes, specs and retros", "🚀", "#6366f1", new[]
        {
            new TemplateSection("Planning", "#6366f1", new[] { new TemplatePage("Project brief", "🎯"), new TemplatePage("Meeting notes", "🤝") }),
            new TemplateSection("Docs", "#0ea5e9", new[] { new TemplatePage("Specs", "📐") }),
            new TemplateSection("Retros", "#ec4899", new[] { new TemplatePage("Retro", "🔁") }),
        }),
        new("meetings", "Meetings", "Meetings", "Weekly syncs and one-on-ones", "🗓️", "#f59e0b", new[]
        {
            new TemplateSection("Team", "#f59e0b", new[] { new TemplatePage("Weekly sync", "🤝") }),
            new TemplateSection("1:1s", "#8b5cf6", new[] { new TemplatePage("1:1 notes", "💬") }),
        }),
        new("studies", "Studies", "Studies", "Lectures, assignments and exam prep", "🎓", "#0ea5e9", new[]
        {
            new TemplateSection("Lectures", "#0ea5e9", new[] { new TemplatePage("Lecture 1", "📝") }),
            new TemplateSection("Assignments", "#f59e0b", new[] { new TemplatePage("Assignments", "✅") }),
            new TemplateSection("Exams", "#ef4444", new[] { new TemplatePage("Exam prep", "🧠") }),
        }),
    };

    public static NotebookTemplate NotebookTemplate(string id) => NotebookTemplates.FirstOrDefault(t => t.Id == id) ?? NotebookTemplates[0];

    /// <summary>"Creates Journal, Ideas, Reading. Each page offers page templates when you open it." (nothing for Blank).</summary>
    public static string? TemplateHint(NotebookTemplate t) =>
        t.Id == "blank" ? null : "Creates " + string.Join(", ", t.Sections.Select(s => s.Name)) + ". Each page offers page templates when you open it.";

    // ---- calendar drag (the web's CalendarView.drop) ----

    /// <summary>What dropping a task on a day (or on the No date tray, <paramref name="day"/> null) changes: nothing when it is already there; the new date; or the date and its time cleared.</summary>
    public static TaskPatch? DropPatch(string? currentDue, string? day)
    {
        if (currentDue == day) return null;
        return day is null ? new TaskPatch(ClearDue: true, ClearDueTime: true) : new TaskPatch(DueDate: day);
    }

    // ---- custom repeat (the web's CustomRecurrence) ----

    public static readonly string[] RepeatUnits = { "day", "weekday", "week", "month", "year" };

    /// <summary>The editor's starting values: the rule being edited, or "every week on the due date's weekday".</summary>
    public static CustomRepeat StartRepeat(N.TaskRecurrence? rule, string anchor)
    {
        var dow = TaskLogic.Weekday(anchor);
        var dom = TaskLogic.MonthDay(anchor);
        var nth = Math.Min(4, (dom + 6) / 7);
        if (rule is null) return new CustomRepeat("week", 1, new[] { dow }, "day", dom, nth, dow, "never", null, 10, false);
        var every = rule.Freq == "weekday" ? 1 : (int)(rule.Interval ?? 1);
        var mode = rule.ByNthWeekday is not null ? "nth" : rule.ByMonthDay == -1 ? "last" : "day";
        return new CustomRepeat(rule.Freq, Math.Clamp(every, 1, 365),
            rule.ByWeekday is { Length: > 0 } d ? d.Select(x => (int)x).ToList() : new[] { dow }, mode,
            rule.ByMonthDay is > 0 and var md ? md : dom, rule.ByNthWeekday is { } nw ? nw.N : nth, rule.ByNthWeekday is { } nw2 ? nw2.Weekday : dow,
            rule.Until is not null ? "until" : rule.Count is not null ? "count" : "never", rule.Until, rule.Count is { } c ? (int)c : 10, rule.Basis == "completion");
    }

    /// <summary>The rule the editor describes (the web's useMemo). Null when "On date" has no valid date yet.</summary>
    public static N.TaskRecurrence? BuildRepeat(CustomRepeat f, string anchor)
    {
        var dow = TaskLogic.Weekday(anchor);
        var dom = TaskLogic.MonthDay(anchor);
        string? until = null; uint? count = null;
        if (f.Ends == "until") { if (TaskLogic.ParseDay(f.Until) is null) return null; until = f.Until; }
        if (f.Ends == "count" && f.Count >= 1) count = (uint)Math.Min(10000, f.Count);
        var basis = f.FromCompletion ? "completion" : null;
        if (f.Unit == "weekday") return new N.TaskRecurrence("weekday", null, null, null, null, until, count, basis);
        var every = (uint)Math.Clamp(f.Every, 1, 365);
        switch (f.Unit)
        {
            case "week":
                var days = f.Days.Count > 0 ? f.Days.Distinct().OrderBy(d => (d + 6) % 7).Select(d => (uint)d).ToArray() : new[] { (uint)dow };
                return new N.TaskRecurrence("week", every, days, null, null, until, count, basis);
            case "month":
                if (f.MonthMode == "nth") return new N.TaskRecurrence("month", every, null, null, new N.TaskNthWeekday((sbyte)f.Nth, (byte)f.NthDay), until, count, basis);
                return new N.TaskRecurrence("month", every, null, f.MonthMode == "last" ? -1 : Math.Clamp(f.MonthDay, 1, 31), null, until, count, basis);
            case "year":
                return new N.TaskRecurrence("year", every, null, dom, null, until, count, basis);
            default:
                return new N.TaskRecurrence("day", every, null, null, null, until, count, basis);
        }
    }

    /// <summary>"1st", "2nd" ... "4th", "last" (the web's NTH_LABEL).</summary>
    public static string NthLabel(int n) => n switch { 1 => "1st", 2 => "2nd", 3 => "3rd", 4 => "4th", 5 => "5th", -1 => "last", _ => n + "th" };

    // ---- "From the note" (the web's NoteNotes) ----

    /// <summary>The markdown the core's <c>TaskNotes</c> answers, as lines: "- [x] done" a ticked box, "- [ ] open" a box, "- text" or "* text" a bullet, an indent of 2 spaces a level.
    /// Bold, italic, code and links are shown as their words (no inline marks here).</summary>
    public static IReadOnlyList<NoteLine> NoteLines(string markdown)
    {
        var res = new List<NoteLine>();
        if (string.IsNullOrWhiteSpace(markdown)) return res;
        foreach (var raw in markdown.ReplaceLineEndings(Environment.NewLine).Split(Environment.NewLine))
        {
            var line = raw.Trim();
            if (line.Length == 0) { res.Add(new NoteLine(0, "", "", false, true)); continue; }
            var depth = (raw.Length - raw.TrimStart().Length) / 2;
            var check = System.Text.RegularExpressions.Regex.Match(line, @"^- \[([ x])\] (.*)$");
            var bullet = System.Text.RegularExpressions.Regex.Match(line, @"^[-*] (.*)$");
            if (check.Success) res.Add(new NoteLine(depth, check.Groups[1].Value == "x" ? "☑" : "☐", PlainInline(check.Groups[2].Value), check.Groups[1].Value == "x"));
            else if (bullet.Success) res.Add(new NoteLine(depth, "•", PlainInline(bullet.Groups[1].Value), false));
            else res.Add(new NoteLine(depth, "", PlainInline(line), false));
        }
        return res;
    }

    private static string PlainInline(string s)
    {
        s = System.Text.RegularExpressions.Regex.Replace(s, @"\[([^\]]*)\]\(([^)]*)\)", "$1");
        return s.Replace("**", "").Replace("__", "").Replace("`", "");
    }
}
