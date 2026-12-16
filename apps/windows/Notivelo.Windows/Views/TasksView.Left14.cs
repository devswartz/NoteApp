using Microsoft.UI.Xaml;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// left14: the Tasks ribbon's Assignee, Tags, Team and Priority filters open as the web's popover (FilterPopover): it stays open while you tick.
internal sealed partial class TasksView
{
    /// <summary>Open the popover for a multi-pick filter button; false for the buttons that stay plain menus (and for Tags before there are any).</summary>
    private bool ShowPopover(string tip, FrameworkElement anchor)
    {
        if (Host is null) return false;
        var s = State;
        switch (tip)
        {
            case "Tags":
            {
                // tasks across workspaces: one row per tag name; a tick stores every id with that name in the selected workspaces (design §4)
                var tags = TasksAcrossRules.MergeByName(_source.TaskTags().Select(x => (x.Id, x.Name, x.Color)));
                if (tags.Count == 0) return false;
                FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
                {
                    Id = "menu-tags",
                    Options = tags.Select(t => new PopOption(t.Key, t.Name, Id: "menu-tag-" + t.Ids[0])).ToList(),
                    Get = () => KeysOf(tags, s.Tags), Set = v => { s.Tags = IdsOf(tags, v); Apply(); },
                });
                return true;
            }
            case "Notebook":
                FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
                {
                    Id = "menu-notebook",
                    Options = _source.Notebooks.Select(n => new PopOption(n.Id, n.Name, Id: "menu-notebook-" + n.Id)).ToList(),
                    Get = () => s.Notebooks, Set = v => { s.Notebooks = v.ToHashSet(); Apply(); }, Not = () => s.NotebookNot, SetNot = v => { s.NotebookNot = v; if (s.Notebooks.Count > 0) Apply(); },
                });
                return true;
            case "Section":
                FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
                {
                    Id = "menu-section", Options = SectionFilterRules.Options(_source.Notebooks),
                    Get = () => s.Sections, Set = v => { s.Sections = v.ToHashSet(); Apply(); }, Not = () => s.SectionNot, SetNot = v => { s.SectionNot = v; if (s.Sections.Count > 0) Apply(); },
                });
                return true;
            case "Without tags":
            {
                var tags = TasksAcrossRules.MergeByName(_source.TaskTags().Select(x => (x.Id, x.Name, x.Color)));
                if (tags.Count == 0) return false;
                FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
                {
                    Id = "menu-notags",
                    Options = tags.Select(t => new PopOption(t.Key, t.Name, Id: "menu-notag-" + t.Ids[0])).ToList(),
                    Get = () => KeysOf(tags, s.TagsNone), Set = v => { s.TagsNone = IdsOf(tags, v); Apply(); },
                });
                return true;
            }
            case "Team":
            {
                EnsureTeams();
                // tasks across workspaces: teams merged by name (their path, "Parent › Team"); a tick stores every id with that name
                var teams = _source.TaskTeams();
                var merged = TasksAcrossRules.MergeByName(teams.Select(x => (x.Id, x.Label, x.Color)));
                var opts = new List<PopOption> { new("none", "No team", Id: "menu-team-none") };
                var members = (_teamDetails ?? Array.Empty<TeamDetail>()).ToDictionary(d => d.Id, d => d.MemberIds.Count);
                opts.InsertRange(0, merged.Select(m =>
                {
                    var t = teams.First(x => x.Id == m.Ids[0]);
                    var parent = t.ParentId is { } pid && teams.FirstOrDefault(x => x.Id == pid) is { } pt ? TasksAcrossRules.NameKey(pt.Label) : null;
                    return new PopOption(m.Key, t.Name, Sub: t.Depth > 0 ? t.Label : null, Depth: t.Depth, Parent: t.Depth > 0 ? parent : null,
                        Hint: members.GetValueOrDefault(t.Id) is > 0 and var n ? n.ToString() : null, Id: "menu-team-" + t.Id);
                }));
                FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
                {
                    Id = "menu-team", Options = opts,
                    Get = () => KeysOf(merged, s.Teams), Set = v => { s.Teams = IdsOf(merged, v); Apply(); }, Not = () => s.TeamNot, SetNot = v => { s.TeamNot = v; if (s.Teams.Count > 0) Apply(); },
                    CoverParents = () => s.IncludeSubteams,
                    SubteamsOffered = () => FilterPopoverRules.OffersSubteams(s.Teams, teams.Select(t => (t.Id, t.ParentId))),
                    Subteams = () => s.IncludeSubteams, SetSubteams = on => { s.IncludeSubteams = on; Apply(); },
                });
                return true;
            }
            case "Priority":
                FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
                {
                    Id = "menu-priority",
                    Options = Enumerable.Range(1, 4).Select(n => new PopOption(n.ToString(), TaskViewState.PriorityLabel(n), Id: "menu-priority-" + n)).ToList(),
                    Get = () => s.Priority.Select(p => p.ToString()).ToList(), Set = v => { s.Priority = v.Select(int.Parse).ToHashSet(); Apply(); }, Not = () => s.PriorityNot, SetNot = v => { s.PriorityNot = v; if (s.Priority.Count > 0) Apply(); },
                });
                return true;
            case "Source":
                FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
                {
                    Id = "menu-source",
                    Options = new List<PopOption> { new("notes", "On pages", Id: "menu-source-notes"), new("standalone", "Standalone", Id: "menu-source-standalone") },
                    Get = () => s.Source, Set = v => { s.Source = v.ToHashSet(); Apply(); }, Not = () => s.SourceNot, SetNot = v => { s.SourceNot = v; if (s.Source.Count > 0) Apply(); },
                });
                return true;
            case "Assigned by":
            {
                var opts = new List<PopOption> { new("me", "Me", Id: "menu-assignedby-me") };
                foreach (var m in _source.TaskMembers()) opts.Add(new PopOption(m.Id, m.Name.Length > 0 ? m.Name : m.Email, Id: "menu-assignedby-" + m.Id));
                FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
                {
                    Id = "menu-assignedby", Options = opts,
                    Get = () => s.AssignedBy, Set = v => { s.AssignedBy = v.ToHashSet(); Apply(); }, Not = () => s.AssignedByNot, SetNot = v => { s.AssignedByNot = v; if (s.AssignedBy.Count > 0) Apply(); },
                });
                return true;
            }
            case "Assignee":
                _ = ShowAssigneePopover(anchor);   // a failure is shown as a toast inside
                return true;
        }
        return false;
    }

    /// <summary>The ticked names of a merged list: the keys whose ids are stored, plus stored values no name covers ("none", a workspace not selected now).</summary>
    private static List<string> KeysOf(IReadOnlyList<MergedName> names, HashSet<string> ids)
    {
        var keys = names.Where(m => m.Ids.Any(ids.Contains)).Select(m => m.Key).ToList();
        keys.AddRange(ids.Where(id => !names.Any(m => m.Ids.Contains(id))));
        return keys;
    }

    /// <summary>The ids to store for ticked names: every id of each name; a value that is no name's key is kept as it is.</summary>
    private static HashSet<string> IdsOf(IReadOnlyList<MergedName> names, IReadOnlyList<string> keys) =>
        keys.SelectMany(k => names.FirstOrDefault(m => m.Key == k)?.Ids ?? (IReadOnlyList<string>)new[] { k }).ToHashSet();

    /// <summary>The Assignee filter: Me / Someone else / Unassigned, then everyone under their teams (see <see cref="Left12Rules.FilterGroups"/>), the open-task counts as hints.
    /// The teams are read first, so it opens a moment after the click.</summary>
    private IReadOnlyList<TeamDetail>? _teamDetails;

    private async Task ShowAssigneePopover(FrameworkElement anchor)
    {
        try { await ShowAssigneePopoverCore(anchor); }
        catch (Exception e) { Host?.Toast("The assignee filter could not open: " + e.Message, true); }
    }

    private async Task ShowAssigneePopoverCore(FrameworkElement anchor)
    {
        if (Host is null) return;
        var where = FilterPopover.Where(anchor);
        var s = State;
        // the teams are read once and kept, so reopening is at once (a first open waits for them)
        var teams = _teamDetails ?? (_teamDetails = (await _source.LoadTeams()).Value ?? Array.Empty<TeamDetail>());
        if (Host is null) return;
        Host.Overlay.CloseAll();
        var members = _source.TaskMembers();   // the people of every selected workspace (ids are global)
        var people = members.Select(m => (m.Id, m.Name.Length > 0 ? m.Name : m.Email)).ToList();
        var names = people.ToDictionary(p => p.Id, p => p.Item2);
        var openBy = AssigneeCountRules.OpenByAssignee(_source.TaskFacts().Select(t => (t.AssigneeId, t.Done)));
        var opts = new List<PopOption>
        {
            new("me", "Me", Id: "menu-assignee-me"), new("others", "Someone else", Id: "menu-assignee-others"), new("unassigned", "Unassigned", Id: "menu-assignee-unassigned"),
        };
        var groups = Left12Rules.FilterGroups(teams, people);
        var teamsOf = groups.Where(fg => fg.Group.Name.Length > 0).SelectMany(fg => fg.Group.Direct.Select(id => (id, fg.Group.Name))).GroupBy(x => x.id).ToDictionary(g => g.Key, g => string.Join(", ", g.Select(x => x.Name).Distinct()));
        var seen = new Dictionary<string, int>();
        foreach (var fg in groups)
        {
            var g = fg.Group; var headed = g.Name.Length > 0;
            if (headed) opts.Add(new PopOption("team:" + g.Name, g.Name, Depth: g.Depth, Group: fg.All, Hint: AssigneeCountRules.Hint(fg.All, openBy), Id: "menu-assignee-team-" + Controls.PopupMenu.Slug(g.Name)));
            foreach (var id in g.Direct)
            {
                var n = seen[id] = seen.GetValueOrDefault(id) + 1;
                opts.Add(new PopOption(id, names[id], Sub: teamsOf.GetValueOrDefault(id), Depth: headed ? g.Depth + 1 : 0, Hint: AssigneeCountRules.Hint(new[] { id }, openBy), Id: "menu-assignee-" + id + (n > 1 ? "-" + n : "")));
            }
        }
        FilterPopover.Show(Host.Overlay, anchor, new FilterPopoverSpec
        {
            Id = "menu-assignee", Options = opts,
            Get = () => s.Assignee, Set = v => { s.Assignee = v.ToHashSet(); Apply(); }, Not = () => s.AssigneeNot, SetNot = v => { s.AssigneeNot = v; if (s.Assignee.Count > 0) Apply(); },
        }, where);
        if ((await _source.LoadTeams()).Value is { } fresh) _teamDetails = fresh;   // for the next open
    }
}
