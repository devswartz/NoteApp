using System.Diagnostics;
using System.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Input;
using SkiaSharp;
using Spike.Draw;
using Uno.WinUI.Graphics2DSK;

namespace Spike.UnoHead;

/// <summary>Uno's SKCanvasElement hosting the shared Spike.Draw scene: the stand-in for BoxTextView's CanvasControl.</summary>
public sealed class SpikeCanvas : SKCanvasElement
{
    readonly Scene _scene = new();
    readonly SceneState _state = new();
    readonly DispatcherTimer _blink = new() { Interval = TimeSpan.FromMilliseconds(530) };
    readonly DispatcherTimer _exit = new();
    readonly List<double> _frames = new();
    readonly StringBuilder _events = new();
    float _w = 1, _h = 1;
    int _moves;

    public SpikeCanvas()
    {
        HorizontalAlignment = HorizontalAlignment.Stretch;
        VerticalAlignment = VerticalAlignment.Stretch;
        _blink.Tick += (_, _) => { _state.CaretOn = !_state.CaretOn; Invalidate(); };
        _blink.Start();
        PointerPressed += OnPressed;
        PointerEntered += (_, e) => _events.AppendLine("pointer entered");
        PointerMoved += (_, e) => { if (++_moves <= 3) _events.AppendLine("pointer moved " + e.GetCurrentPoint(this).Position); };
        PointerReleased += (_, e) => _events.AppendLine("pointer released");
        IsTabStop = true;
        Loaded += (_, _) => Focus(FocusState.Programmatic);
        KeyDown += (_, e) => _events.AppendLine("key down " + e.Key);

        var secs = int.TryParse(Environment.GetEnvironmentVariable("SPIKE_EXIT_SECONDS"), out var s) ? s : 0;
        if (secs > 0)
        {
            _exit.Interval = TimeSpan.FromSeconds(secs);
            _exit.Tick += (_, _) => { _exit.Stop(); Finish(); Application.Current.Exit(); };
            _exit.Start();
        }
    }

    public void AttachInput(UIElement host)
    {
        host.PointerPressed += OnPressed;
        host.PointerEntered += (_, e) => _events.AppendLine("host: pointer entered");
        host.PointerMoved += (_, e) => { if (++_moves <= 3) _events.AppendLine("host: pointer moved " + e.GetCurrentPoint(this).Position); };
        host.PointerReleased += (_, e) => _events.AppendLine("host: pointer released");
        host.KeyDown += (_, e) => _events.AppendLine("host: key down " + e.Key);
    }

    void OnPressed(object sender, PointerRoutedEventArgs e)
    {
        var p = e.GetCurrentPoint(this).Position;
        var (sc, ox, oy) = Scene.Fit(_w, _h);
        var v = new SKPoint(((float)p.X - ox) / sc, ((float)p.Y - oy) / sc);
        _state.Click = v;
        _state.CaretOn = true;
        _events.AppendLine($"pointer pressed at element ({p.X:F0},{p.Y:F0}) -> virtual ({v.X:F0},{v.Y:F0}); pointer type {e.Pointer.PointerDeviceType}");
        Invalidate();
    }

    protected override void RenderOverride(SKCanvas canvas, Windows.Foundation.Size area)
    {
        _w = (float)area.Width; _h = (float)area.Height;
        var sw = Stopwatch.StartNew();
        _scene.Draw(canvas, _w, _h, _state);
        _frames.Add(sw.Elapsed.TotalMilliseconds);
    }

    void Finish()
    {
        var dir = Environment.GetEnvironmentVariable("SPIKE_OUT") ?? ".";
        Directory.CreateDirectory(dir);
        var sb = new StringBuilder(_scene.Log.ToString());
        sb.AppendLine($"uno host: element area {_w:F0}x{_h:F0}");
        sb.AppendLine($"uno host: {_frames.Count} frames drawn; draw callback ms: first {(_frames.Count > 0 ? _frames[0] : 0):F1}, avg(after first) {(_frames.Count > 1 ? _frames.Skip(1).Average() : 0):F2}, max {(_frames.Count > 0 ? _frames.Max() : 0):F1}");
        sb.Append(_events);
        File.WriteAllText(Path.Combine(dir, "uno-metrics.txt"), sb.ToString());
        // same scene to a PNG from inside the app process (offscreen surface, no window involved)
        using var surf = SKSurface.Create(new SKImageInfo(1600, 1312));
        _scene.Draw(surf.Canvas, 1600, 1312, new SceneState());
        using var data = surf.Snapshot().Encode(SKEncodedImageFormat.Png, 100);
        File.WriteAllBytes(Path.Combine(dir, "uno-app-offscreen.png"), data.ToArray());
    }
}
