using Notivelo.Windows.Data;

namespace Notivelo.Windows.Text;

/// <summary>A task ticked on a Tasks list stays on its row for a moment, dimmed, before it leaves the open list (the web's <c>lingering</c>:
/// store/tasks.ts toggleTask, lib/taskViews.ts visibleOpen, <c>.task-row.is-lingering</c>).</summary>
public static class LingerRules
{
    /// <summary>How long the ticked row stays (the web's 1400 ms).</summary>
    public const int Milliseconds = 1400;

    /// <summary>The row's opacity while it stays (the web's 0.55).</summary>
    public const double Opacity = 0.55;

    /// <summary>The tasks as the open lists read them: a finished task that still lingers counts as open, so it keeps its group and its place.
    /// The same list comes back when nothing lingers.</summary>
    public static IReadOnlyList<TaskFact> AsOpen(IReadOnlyList<TaskFact> facts, IReadOnlyCollection<string> lingering)
    {
        if (lingering.Count == 0 || !facts.Any(t => t.Done && lingering.Contains(t.Item.Id))) return facts;
        return facts.Select(t => t.Done && lingering.Contains(t.Item.Id) ? t with { Item = t.Item with { Done = false } } : t).ToList();
    }

    /// <summary>The row to draw for a listed task: a lingering one is drawn finished (ticked, struck through), which it is.</summary>
    public static TaskItem Drawn(TaskItem t, IReadOnlyCollection<string> lingering) => !t.Done && lingering.Contains(t.Id) ? t with { Done = true } : t;
}
