namespace Notivelo.Windows.Text;

/// <summary>Where the toasts sit (Overlay.cs): <see cref="Floor"/> px above the window's bottom edge, or <see cref="Gap"/> px above the highest
/// bar on screen along the bottom (a select bar), so a toast's Undo never lies over the bar's buttons.</summary>
public static class ToastRules
{
    /// <summary>The toasts' distance from the bottom edge with no bar under them.</summary>
    public const double Floor = 28;

    /// <summary>The room kept between a bar's top and the toasts.</summary>
    public const double Gap = 8;

    /// <summary>The toasts' bottom margin in a host <paramref name="hostHeight"/> px high: above every bar of <paramref name="barTops"/> (the tops of the
    /// bars on screen, from the host's top), never under the floor.</summary>
    public static double Lift(double hostHeight, IEnumerable<double> barTops)
    {
        var lift = Floor;
        foreach (var top in barTops) lift = Math.Max(lift, hostHeight - top + Gap);
        return lift;
    }
}

/// <summary>The one drop target lit by a drag (the notebook dropdown's rows and workspace headers): it is remembered with the way to put it out, so the
/// light goes when the drag moves on, leaves, drops or ends anywhere (Esc, let go outside, a refused drop).</summary>
public sealed class DropLight
{
    private object? _on;
    private Action? _out;

    /// <summary><paramref name="target"/> is lit now; <paramref name="putOut"/> takes its light off. Another target that was lit goes out.</summary>
    public void Show(object target, Action putOut)
    {
        if (ReferenceEquals(_on, target)) return;
        Clear();
        _on = target; _out = putOut;
    }

    /// <summary>The drag left <paramref name="target"/>: its light goes out (another target's stays).</summary>
    public void Leave(object target) { if (ReferenceEquals(_on, target)) Clear(); }

    /// <summary>The drag ended, or is over nothing that takes it: no target stays lit.</summary>
    public void Clear()
    {
        var putOut = _out;
        _on = null; _out = null;
        putOut?.Invoke();
    }
}
