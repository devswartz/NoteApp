using Notivelo.Windows.Text;

namespace Notivelo.Windows.Data;

// The task model on Windows (docs/design/task-model.md phase 5; docs/rewrite/status/notes/task-model-native.md; Apple's TaskModel.swift):
// - Cut works like Excel: the task lines fade (dashed) and nothing changes until a paste, which is a server move. Esc, a new copy or cut,
//   or another app taking the clipboard cancels it.
// - Copy then paste duplicates; "Copy link" pastes a chip (taskLink); Break free detaches; Promote lifts a subtask out.
// - One delete to Trash with Undo; bulk selection of task lines in notes, with a bar.
// Against a server without `tasks2` everything here stays off and the old behaviour stays.

/// <summary>This device's task-model state (never synced): whether the server has it, the pending cut, the note's bulk selection.
/// UI thread only. <see cref="Changed"/> asks the task lines, rows and bars to draw again.</summary>
internal static class NoteTasks
{
    /// <summary>The server has the task model's calls (<c>tasks2</c> in /api/health); false until known.</summary>
    public static bool Supported { get; set; }

    /// <summary>The pending cut: these task lines and rows are drawn faded until a paste or Esc.</summary>
    public static IReadOnlySet<string> Cut => _cut;
    private static HashSet<string> _cut = new();

    /// <summary>The note's bulk selection: its page and the picked task lines (in the order picked).</summary>
    public static string? PickPage { get; private set; }
    private static readonly List<string> _picked = new();

    public static event Action? Changed;

    public static void Raise() => Changed?.Invoke();

    public static void SetCut(IEnumerable<string> ids)
    {
        _cut = new HashSet<string>(ids);
        Raise();
    }

    public static bool IsCut(string id) => _cut.Contains(id);

    public static bool IsPicked(string page, string id) => PickPage == page && _picked.Contains(id);

    /// <summary>The picks of this page.</summary>
    public static IReadOnlyList<string> PicksOn(string? page) => page is not null && PickPage == page ? _picked.ToList() : Array.Empty<string>();

    /// <summary>Ctrl-click on a circle, "Select" in the line menu.</summary>
    public static void Toggle(string id, string page)
    {
        NoteTaskPicks.Toggle(_picked, ref _pickPageField, id, page);
        PickPage = _pickPageField;
        _anchor = id;
        Raise();
    }
    private static string? _pickPageField;
    /// <summary>The line toggled last (picked or let go): a Shift-click range starts there.</summary>
    private static string? _anchor;

    /// <summary>"All" in the bar: every task line on the page.</summary>
    public static void SelectAll(IEnumerable<string> ids, string page)
    {
        _picked.Clear();
        _picked.AddRange(ids.Distinct());
        PickPage = _pickPageField = page;
        Raise();
    }

    /// <summary>Esc, Done, or a plain clear: no picks, and the Task menu's selection mode is off.</summary>
    public static void ClearPicks()
    {
        if (_picked.Count == 0 && !Sticky) return;
        _picked.Clear();
        _anchor = null;
        Sticky = false;
        Raise();
    }

    /// <summary>The Task menu's "Select tasks" (docs/design/notes-task-dropdown.md): selection mode that stays on until Done or Esc. Every task line shows a
    /// select box, a click anywhere on a line toggles it, the bar shows with nothing picked, and a bar action lets the lines go but keeps the mode.</summary>
    public static bool Sticky { get; private set; }

    /// <summary>Selection mode is on for this page.</summary>
    public static bool SelectMode(string? page) => Sticky && page is not null && PickPage == page;

    public static void StartSelectMode(string page)
    {
        if (PickPage != page) _picked.Clear();
        PickPage = _pickPageField = page;
        Sticky = true;
        Raise();
    }

    /// <summary>After a bar or menu action on the picked lines: they are let go; the selection mode stays on.</summary>
    public static void AfterAction()
    {
        if (!Sticky) { ClearPicks(); return; }
        if (_picked.Count == 0) return;
        _picked.Clear();
        Raise();
    }

    /// <summary>Shift-click in selection mode: every line from the last one picked to <paramref name="id"/> (page order) is picked.</summary>
    public static void Extend(string id, IReadOnlyList<string> all, string page)
    {
        var last = PickPage == page ? _anchor ?? (_picked.Count > 0 ? _picked[^1] : null) : null;
        var a = last is null ? -1 : all.ToList().IndexOf(last);
        var b = all.ToList().IndexOf(id);
        if (a < 0 || b < 0) { Toggle(id, page); return; }
        for (var i = Math.Min(a, b); i <= Math.Max(a, b); i++) if (!_picked.Contains(all[i])) _picked.Add(all[i]);
        _anchor = id;
        Raise();
    }
}

/// <summary>"Show completed tasks", off: the page's completed task lines and their notes are hidden (per page, on this device; the web's kv <c>noteapp.hideDoneTasks</c>).</summary>
internal static class HideDoneTasks
{
    public static bool IsOn(string? page) => page is not null && AppSettings.HideDoneTasks.Contains(page);

    public static void Set(string page, bool hide)
    {
        AppSettings.SetHideDoneTasks(page, hide);
        NoteTasks.Raise();
    }
}

/// <summary>What a task-model call came back with: an error, or the Undo of the change (for the toast), whether it was queued offline, the server's notes,
/// and for a paste its kind ("moved", "duplicated", "linked", "detached") and the tasks.</summary>
public sealed record TaskOutcome(string? Error, Notivelo.Native.TaskUndo? Undo = null, bool Queued = false, IReadOnlyList<string>? Changes = null,
    string? Kind = null, IReadOnlyList<string>? Ids = null)
{
    public bool Ok => Error is null;
    public static TaskOutcome Fail(string error) => new(error);
    public IReadOnlyList<string> Notes => Changes ?? Array.Empty<string>();
}
