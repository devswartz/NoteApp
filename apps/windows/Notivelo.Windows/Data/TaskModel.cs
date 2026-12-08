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
        Raise();
    }
    private static string? _pickPageField;

    /// <summary>"All" in the bar: every task line on the page.</summary>
    public static void SelectAll(IEnumerable<string> ids, string page)
    {
        _picked.Clear();
        _picked.AddRange(ids.Distinct());
        PickPage = _pickPageField = page;
        Raise();
    }

    public static void ClearPicks()
    {
        if (_picked.Count == 0) return;
        _picked.Clear();
        Raise();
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
