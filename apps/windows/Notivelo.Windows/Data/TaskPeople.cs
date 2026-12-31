using System;
using System.Collections.Generic;
using System.Linq;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>Who a task's assignee is to this viewer (the web's three states).</summary>
public enum AssigneeState { Unassigned, Named, SomeoneElse }

/// <summary>One person to name on a task: of the task's OWN workspace, on its page (null: on none).</summary>
public readonly record struct PersonAsk(string Workspace, string? Page, string User);

/// <summary>The words and rules for a task's people; the lookup itself is the core's (<c>task_people</c>: the task's workspace members,
/// then the page's people).</summary>
public static class TaskPeopleRules
{
    public const string SomeoneElse = "Someone else";
    public const string AssignedToSomeoneElse = "Assigned to someone else";
    public const string FormerMember = "a former member";

    /// <summary>An assigned task whose person has no name here is someone else's, never unassigned.</summary>
    public static AssigneeState State(string? assigneeId, string? name) =>
        string.IsNullOrEmpty(assigneeId) ? AssigneeState.Unassigned : string.IsNullOrEmpty(name) ? AssigneeState.SomeoneElse : AssigneeState.Named;

    /// <summary>The task panel's assignee.</summary>
    public static string PanelLabel(string? assigneeId, string? name) => State(assigneeId, name) switch
    {
        AssigneeState.Named => name!,
        AssigneeState.SomeoneElse => SomeoneElse,
        _ => "Unassigned",
    };
}

/// <summary>
/// The names tasks have been given, kept by the screen that draws them. <see cref="Find"/> answers at once from what the device has
/// (so a name is there when the page first shows) and notes who to ask the server about; <see cref="Learn"/> takes the answer.
/// Not thread safe: the UI thread's.
/// </summary>
public sealed class TaskPeopleBook
{
    /// <summary>A person looked up longer ago than this (ms) is looked up again: the core's own freshness.</summary>
    public const long FreshFor = 60_000;

    private readonly Func<PersonAsk, N.TaskPerson?> _cached;
    private readonly Func<long> _now;
    private readonly Dictionary<PersonAsk, N.TaskPerson> _named = new();
    private readonly Dictionary<PersonAsk, long> _looked = new();
    private readonly HashSet<PersonAsk> _pending = new();

    public TaskPeopleBook(Func<PersonAsk, N.TaskPerson?> cached, Func<long> now)
    {
        _cached = cached;
        _now = now;
    }

    public bool HasPending => _pending.Count > 0;

    /// <summary>The person, or null when there is no name for them (yet).</summary>
    public N.TaskPerson? Find(string workspace, string? page, string userId)
    {
        var ask = new PersonAsk(workspace, string.IsNullOrEmpty(page) ? null : page, userId);
        var now = _now();
        if (!_looked.TryGetValue(ask, out var at) || now - at >= FreshFor)
        {
            _looked[ask] = now;
            _pending.Add(ask);
            if (_cached(ask) is { } p) _named[ask] = p;
        }
        return _named.GetValueOrDefault(ask);
    }

    /// <summary>Who to ask the server about, one group per workspace and page.</summary>
    public IReadOnlyList<PersonAsk[]> TakePending()
    {
        var groups = _pending.GroupBy(a => (a.Workspace, a.Page)).Select(g => g.ToArray()).ToList();
        _pending.Clear();
        return groups;
    }

    /// <summary>The core's answer for <paramref name="asked"/> (it never fails: offline it answers from the device, so someone missing
    /// from it has no name this viewer may see). True when anything to show changed.</summary>
    public bool Learn(IReadOnlyList<PersonAsk> asked, IReadOnlyList<N.TaskPerson> answer)
    {
        var changed = false;
        foreach (var ask in asked)
        {
            if (answer.FirstOrDefault(p => p.Id == ask.User) is { } person)
            {
                if (_named.TryGetValue(ask, out var was) && was == person) continue;
                _named[ask] = person;
                changed = true;
            }
            else changed |= _named.Remove(ask);
        }
        return changed;
    }
}
