using System.Drawing;

namespace Notivelo.Windows.UiTests;

/// <summary>A top-level window as <see cref="WindowShot"/> sees it. <paramref name="Frame"/> is its visible frame in physical pixels.</summary>
internal sealed record ShotWindow(IntPtr Handle, int ProcessId, bool Visible, bool Cloaked, bool Minimised, Rectangle Frame);

/// <summary>The harness's safety rules, with no UI in them: Notivelo.Windows.Tests runs their tests. The UI tests run on a real, logged-in PC and
/// their evidence is public, so they may only photograph the app they started, and only with made-up data in it.</summary>
internal static class RunRules
{
    /// <summary>The windows a picture may show, in the order given: those of the process under test (never by title) that are on the desktop. A minimised
    /// window is parked far off the screen and has nothing to show.</summary>
    public static List<ShotWindow> InPicture(IEnumerable<ShotWindow> windows, int processId, Rectangle desktop) =>
        windows.Where(w => w.ProcessId == processId && w.Visible && !w.Cloaked && !w.Minimised && w.Frame.Width > 0 && w.Frame.Height > 0 && w.Frame.IntersectsWith(desktop)).ToList();

    /// <summary>The part of the desktop the picture covers: the frame of <paramref name="frameOf"/>, which must be one of <paramref name="shown"/>, or when none is
    /// asked for the smallest rectangle around them all, no larger than the desktop.</summary>
    public static Rectangle Canvas(IReadOnlyList<ShotWindow> shown, IntPtr frameOf, Rectangle desktop)
    {
        if (shown.Count == 0) throw new InvalidOperationException("the app has no window to capture (hidden, minimised or closed)");
        if (frameOf == IntPtr.Zero) return Rectangle.Intersect(shown.Select(w => w.Frame).Aggregate(Rectangle.Union), desktop);
        return (shown.FirstOrDefault(w => w.Handle == frameOf) ?? throw new InvalidOperationException("the app's main window is not showing (hidden, minimised or closed)")).Frame;
    }

    /// <summary>Why the app must not be started like this, or null when it may. The sample modes never sign in. Every other value of NOTIVELO_SOURCE is the real app
    /// on a server: that has to be a server on this PC (the demo server) and a data folder of the run's own, or it could open the PC user's account.</summary>
    public static string? Refusal(string? source, string? server, string? dataDir)
    {
        if (string.IsNullOrWhiteSpace(source)) return "NOTIVELO_SOURCE is empty: that is the PC user's own Notivelo";
        if (string.IsNullOrWhiteSpace(dataDir)) return "NOTIVELO_DATA_DIR is empty: the app would use the PC user's own data folder";
        if (new[] { "offline", "sample", "signup", "bdd" }.Contains(source, StringComparer.OrdinalIgnoreCase)) return null;
        return Uri.TryCreate(server?.Trim(), UriKind.Absolute, out var u) && (u.Scheme is "http" or "https") && u.IsLoopback
            ? null : $"NOTIVELO_SOURCE={source} signs in to a server, and NOTIVELO_SERVER is not a server on this PC (http://127.0.0.1:<port>)";
    }
}
