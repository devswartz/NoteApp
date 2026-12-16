using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.UI;

namespace Notivelo.Windows.Controls;

/// <summary>Going to a task's line from outside the page (the Tasks view's page chip, the task sheet's page crumb), as the web's
/// <c>?task=&lt;id&gt;</c> deep link in PageView.tsx and Apple's TaskFlash.swift: once the page has drawn the line it is scrolled to the
/// middle of the view and flashed (a yellow wash that fades, <c>.task-ref.flash</c>). Works when the page was already open and when it
/// still has to load: the open page is asked every 150 ms, up to 30 times, until it has the line laid out.</summary>
internal static class TaskFlash
{
    /// <summary>The web's <c>flash 1.6s ease-out</c>, full wash for the first 40%.</summary>
    private const double Duration = 1.6, Hold = 0.64;
    private static string? _id;
    private static DateTime _start;
    private static readonly List<WeakReference<Border>> _washes = new();
    private static DispatcherTimer? _seek, _fade;
    private static int _gen;

    private static double Elapsed => (DateTime.UtcNow - _start).TotalSeconds;

    /// <summary>Scroll the open page to <paramref name="taskId"/>'s line and flash it, waiting for the page to load and lay out.</summary>
    public static void Start(string taskId)
    {
        _seek?.Stop();
        Clear();
        var gen = ++_gen;
        var tries = 0; var still = 0; double? last = null; var found = false;
        _seek = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(150) };
        _seek.Tick += (s, _) =>
        {
            var timer = (DispatcherTimer)s!;
            if (gen != _gen) { timer.Stop(); return; }
            tries++;
            var top = Notivelo.Windows.Views.PageView.Current?.RevealTask(taskId);
            if (top is { } y)
            {
                if (!found) { found = true; Flash(taskId); }
                // keep centring while the page settles (images and boxes still laying out), as the web's settle loop
                still = last == y ? still + 1 : 0;
                last = y;
                if (still >= 2 || tries > 40) timer.Stop();
            }
            else if (found || tries > 30) timer.Stop();
        };
        _seek.Start();
    }

    /// <summary>A task line was drawn (the box lays its rows out again on every change): it gets the wash while its flash runs.</summary>
    internal static void Decorate(Grid row, string taskId)
    {
        if (_id != taskId || Elapsed >= Duration) return;
        var wash = new Border
        {
            Background = new SolidColorBrush(Color.FromArgb(89, 250, 204, 21)),   // rgba(250, 204, 21, 0.35)
            CornerRadius = row.CornerRadius, IsHitTestVisible = false, Opacity = Level(Elapsed),
            Margin = new Thickness(-row.Padding.Left, -row.Padding.Top, -row.Padding.Right, -row.Padding.Bottom),
        };
        Grid.SetColumnSpan(wash, Math.Max(1, row.ColumnDefinitions.Count));
        row.Children.Insert(0, wash);
        _washes.Add(new WeakReference<Border>(wash));
    }

    private static void Flash(string taskId)
    {
        _id = taskId;
        _start = DateTime.UtcNow;
        Notivelo.Windows.Views.PageView.Current?.FlashTaskRow(taskId);
        _fade ??= new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(33) };
        _fade.Tick -= Fade;
        _fade.Tick += Fade;
        _fade.Start();
    }

    private static void Fade(object? sender, object e)
    {
        var t = Elapsed;
        if (_id is null || t >= Duration) { Clear(); return; }
        var level = Level(t);
        foreach (var w in _washes) if (w.TryGetTarget(out var b)) b.Opacity = level;
    }

    /// <summary>Full for the first 40%, then an ease-out to nothing.</summary>
    private static double Level(double t) => t <= Hold ? 1 : Math.Pow(1 - Math.Min(1, (t - Hold) / (Duration - Hold)), 2);

    private static void Clear()
    {
        _fade?.Stop();
        foreach (var w in _washes)
            if (w.TryGetTarget(out var b) && b.Parent is Panel p) p.Children.Remove(b);
        _washes.Clear();
        _id = null;
    }
}
