using System.Text.Json;

namespace Notivelo.Windows.Data;

/// <summary>The shared BDD scenarios' test hooks (docs/testing/bdd.md, section 6). Active only with <c>NOTIVELO_SOURCE=bdd</c> in an unpackaged build: a packaged
/// (Store or sideloaded MSIX) app never turns them on, whatever its environment says.
/// <list type="bullet">
/// <item><c>NV_BDD_FIXTURES</c>: the folder with <c>sample-data.json</c>, <c>sample.png</c> and <c>Quarterly report.pdf</c> (features/fixtures); the source is built from it
/// (<see cref="SampleNotesSource.ForBdd"/>).</item>
/// <item><c>NV_BDD_STATE_DIR</c>: the scenario's own folder. Settings (<c>settings.json</c>) and the boxes' documents (<c>docs/</c>) are kept there, so "I restart the app"
/// (a relaunch with the same folder) finds them again.</item>
/// <item><c>NV_BDD_PICKS</c>: a JSON array of fixture file names; each open-file dialog returns the next one instead of showing a picker.</item>
/// </list></summary>
internal static class BddHooks
{
    private static readonly Lazy<bool> OnLazy = new(() =>
        string.Equals(Environment.GetEnvironmentVariable("NOTIVELO_SOURCE"), "bdd", StringComparison.OrdinalIgnoreCase) && !Notivelo.Windows.Controls.TaskbarBadge.IsPackaged);

    /// <summary>BDD mode (the sample data from the fixtures, the hooks below, the <c>bdd-page-state</c> readout).</summary>
    public static bool On => OnLazy.Value;

    /// <summary>The fixtures folder (NV_BDD_FIXTURES), or null outside BDD mode.</summary>
    public static string? Fixtures => On && Environment.GetEnvironmentVariable("NV_BDD_FIXTURES") is { Length: > 0 } f ? f : null;

    /// <summary>The scenario's state folder (NV_BDD_STATE_DIR), made when missing; null outside BDD mode or when not set (state stays in memory).</summary>
    public static string? StateDir
    {
        get
        {
            if (!On || Environment.GetEnvironmentVariable("NV_BDD_STATE_DIR") is not { Length: > 0 } d) return null;
            try { Directory.CreateDirectory(d); } catch (Exception) { return null; }
            return d;
        }
    }

    private static Queue<string>? _picks;

    /// <summary>The next file the open-file dialogs return (a full path in the fixtures folder), or null when the queue is empty or BDD mode is off.</summary>
    public static string? NextPick()
    {
        if (!On) return null;
        if (_picks is null)
        {
            _picks = new Queue<string>();
            try
            {
                if (Environment.GetEnvironmentVariable("NV_BDD_PICKS") is { Length: > 0 } json)
                    foreach (var n in JsonSerializer.Deserialize<string[]>(json) ?? Array.Empty<string>()) _picks.Enqueue(n);
            }
            catch (Exception) { }
        }
        if (_picks.Count == 0) return null;
        var name = _picks.Dequeue();
        return Fixtures is { } dir ? Path.Combine(dir, name) : name;
    }
}
