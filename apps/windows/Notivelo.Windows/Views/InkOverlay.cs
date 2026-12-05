using System.Numerics;
using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Geometry;
using Microsoft.Graphics.Canvas.UI.Xaml;
using Windows.Foundation;
using Windows.System;
using Notivelo.Native;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;

namespace Notivelo.Windows.Views;

/// <summary>The top layer of the page canvas while a pen tool is chosen (Apple's InkSession + MacInkInput): it takes the pointer instead of the boxes and
/// turns it into the core's ink calls, one call at the end of each gesture. Pen and highlighter feed an InkStrokeBuilder (pen pressure, the
/// intermediate points) and show its preview while drawing; the eraser (and the pen's eraser end) removes strokes; the lasso selects strokes, drags them
/// and Delete / Backspace removes them. Coordinates are page points from the surface origin. Test readout: automation id "ink-overlay", ItemStatus
/// "strokes=N;selected=M;tool=pen;live=0".</summary>
internal sealed class InkOverlay : UserControl
{
    private enum Mode { None, Stroke, Erase, Lasso, Move }

    private readonly INotesSource _source;
    private readonly string _pageId;
    private readonly InkLayer _under, _over;
    private readonly Action _reload;
    private readonly InkTool _tool = InkTool.Shared;
    private readonly CanvasControl _c = new() { IsHitTestVisible = false };

    private List<InkStroke> _strokes = new();
    private HashSet<string> _selected = new();
    private bool _dark;

    private Mode _mode;
    private uint _pointerId;
    private InkStrokeBuilder? _builder;
    private (byte Tool, uint Color, float Width) _style;
    private bool _pen;
    private ulong _t0;
    private bool _partial;
    private readonly List<float> _track = new();
    private readonly List<Vector2> _poly = new();
    private Vector2 _moveStart, _shift;
    private byte _handle = 9;   // the part of the selection frame being dragged (0-7 resize, 8 rotate, 9 body)
    private (float X0, float Y0, float X1, float Y1) _frame0;
    private float[] _matrix = Identity;
    private static readonly float[] Identity = { 1, 0, 0, 1, 0, 0 };
    private float[]? _liveOps;
    private string _last = "";   // test readout: the last frame-handle gesture (handle, matrix, result)
    private Vector2? _disc;

    public InkOverlay(INotesSource source, string pageId, InkLayer under, InkLayer over, Action reload)
    {
        _source = source; _pageId = pageId; _under = under; _over = over; _reload = reload;
        Background = new SolidColorBrush(Colors.Transparent);
        HorizontalAlignment = HorizontalAlignment.Left; VerticalAlignment = VerticalAlignment.Top;
        IsTabStop = true; UseSystemFocusVisuals = false;
        Content = new Grid { Background = new SolidColorBrush(Colors.Transparent), Children = { _c } };   // a filled backdrop takes the pointer
        AutomationProperties.SetAutomationId(this, "ink-overlay");
        AutomationProperties.SetName(this, "Ink");
        _c.Draw += Draw;
        PointerPressed += OnPressed;
        PointerMoved += OnMoved;
        PointerReleased += OnReleased;
        PointerCanceled += (_, _) => Cancel();
        PointerCaptureLost += (_, _) => Cancel();
        KeyDown += OnKey;
        Loaded += (_, _) => _tool.Changed += ToolChanged;
        Unloaded += (_, _) => { _tool.Changed -= ToolChanged; ClearActions(); _tool.SetSelectionCount(0); };
        ToolChanged();
    }

    /// <summary>The page's readable strokes in drawing order (after any read of the page's ink).</summary>
    public void SetStrokes(IReadOnlyList<InkStroke> strokes, bool dark)
    {
        _strokes = strokes.ToList(); _dark = dark;
        SetSelection(_selected.Where(id => _strokes.Any(s => s.Id == id)).ToHashSet());
        _c.Invalidate();
    }

    private void ToolChanged()
    {
        IsHitTestVisible = _tool.Inking;
        ProtectedCursor = InputSystemCursor.Create(InputSystemCursorShape.Cross);
        if (_mode != Mode.None) Cancel();
        if (_tool.Kind != InkKind.Lasso && _selected.Count > 0) SetSelection(new());
        Status();
    }

    private void Status() =>
        AutomationProperties.SetItemStatus(this,
            $"strokes={_strokes.Count};selected={_selected.Count};tool={_tool.Kind.ToString().ToLowerInvariant()};live={(_mode == Mode.None ? 0 : 1)}" + SelectionStatus());

    /// <summary>For the UI tests: the selection frame (page px) and the first selected stroke's colour, e.g. ";frame=10,20,110,70;color=1D4ED8".</summary>
    private string SelectionStatus()
    {
        if (InkRules.Frame(_strokes, _selected) is not { } f) return "";
        var first = _strokes.FirstOrDefault(s => _selected.Contains(s.Id));
        string H(byte h) { try { var p = NvCore.InkHandlePosition(FrameRect(f), h, 1); return p.Length >= 2 ? $"{p[0]:0},{p[1]:0}" : "0,0"; } catch (Exception) { return "0,0"; } }
        var scale = XamlRoot?.RasterizationScale ?? 1.0;
        return $";frame={f.X0:0},{f.Y0:0},{f.X1:0},{f.Y1:0};color={(first?.Color ?? 0) >> 8:X6};scale={scale:0.00};br={H(4)};rot={H(8)};last={_last}";
    }

    // ---- pointer -----------------------------------------------------------------------------------------------------------------

    private double[] Sample(PointerPoint p)
    {
        var pen = p.PointerDeviceType == PointerDeviceType.Pen;
        var pressure = pen ? Math.Clamp(p.Properties.Pressure, 0.0, 1.0) : 0.5;
        var (alt, az) = pen ? InkRules.Tilt(p.Properties.XTilt, p.Properties.YTilt) : (Math.PI / 2, 0.0);
        return new[] { p.Position.X, p.Position.Y, pressure, alt, az, (p.Timestamp - _t0) / 1000.0 };
    }

    private static Vector2 V(PointerPoint p) => new((float)p.Position.X, (float)p.Position.Y);

    private void OnPressed(object sender, PointerRoutedEventArgs e)
    {
        if (!_tool.Inking || _mode != Mode.None) return;
        var p = e.GetCurrentPoint(this);
        var eraserEnd = p.PointerDeviceType == PointerDeviceType.Pen && p.Properties.IsEraser;
        if (!eraserEnd && !p.Properties.IsLeftButtonPressed) return;
        if (!_source.CanInk(_pageId)) return;
        // drawing ends any text editing (an empty box is removed), and the overlay keeps the keyboard for Delete and undo
        BoxTextView.CloseLinkEditor(); BoxTextView.Focused?.Unfocus(); BoxTextView.LeaveEditing();
        Focus(FocusState.Pointer);
        e.Handled = true;
        CapturePointer(e.Pointer);
        _pointerId = e.Pointer.PointerId;
        _t0 = p.Timestamp;
        _pen = p.PointerDeviceType == PointerDeviceType.Pen;
        Begin(eraserEnd ? InkKind.Eraser : _tool.Kind, p);
    }

    private void OnMoved(object sender, PointerRoutedEventArgs e)
    {
        if (_mode == Mode.None || e.Pointer.PointerId != _pointerId) return;
        // the points since the last event, oldest first (a pen reports more often than the event rate)
        var pts = e.GetIntermediatePoints(this).Reverse().ToList();
        if (pts.Count == 0) pts.Add(e.GetCurrentPoint(this));
        Move(pts);
        e.Handled = true;
    }

    private void OnReleased(object sender, PointerRoutedEventArgs e)
    {
        if (_mode == Mode.None || e.Pointer.PointerId != _pointerId) return;
        var p = e.GetCurrentPoint(this);
        End(p);   // before releasing capture: PointerCaptureLost cancels a live gesture
        ReleasePointerCapture(e.Pointer);
        e.Handled = true;
    }

    // ---- gestures (Apple's InkSession.begin / move / end) --------------------------------------------------------------------------

    private void Begin(InkKind kind, PointerPoint p)
    {
        var at = V(p);
        switch (kind)
        {
            case InkKind.Pen or InkKind.Highlighter:
                if (_tool.StrokeStyle is not { } style) return;
                _style = style;
                _builder = new InkStrokeBuilder(style.Tool, style.Color, style.Width, _pen, _pen);
                try { _builder.PushMany(Sample(p)); } catch (Exception) { }
                _mode = Mode.Stroke;
                DrawLive();
                break;
            case InkKind.Eraser or InkKind.PartialEraser:
                _mode = Mode.Erase; _partial = kind == InkKind.PartialEraser;
                _track.Clear(); _track.Add(at.X); _track.Add(at.Y);
                _disc = at;
                break;
            case InkKind.Lasso:
                if (_selected.Count > 0 && InkRules.Frame(_strokes, _selected) is { } fr && HandleAt(fr, at) is { } h)
                {
                    _mode = Mode.Move; _moveStart = at; _shift = default; _handle = h; _frame0 = fr; _matrix = Identity;
                }
                else
                {
                    SetSelection(new());
                    _mode = Mode.Lasso; _poly.Clear(); _poly.Add(at);
                }
                break;
            default: return;
        }
        Status(); _c.Invalidate();
    }

    private void Move(List<PointerPoint> pts)
    {
        switch (_mode)
        {
            case Mode.Stroke:
                try { _builder?.PushMany(pts.SelectMany(Sample).ToArray()); } catch (Exception) { }
                DrawLive();
                break;
            case Mode.Erase:
                foreach (var p in pts) { var v = V(p); _track.Add(v.X); _track.Add(v.Y); }
                _disc = V(pts[^1]);
                break;
            case Mode.Lasso:
                foreach (var p in pts) { var v = V(p); if (Vector2.Distance(v, _poly[^1]) >= 1.5f) _poly.Add(v); }
                break;
            case Mode.Move:
                DragTo(V(pts[^1]));
                var m = ToMatrix(_matrix);
                _under.Apply(_selected, m); _over.Apply(_selected, m);
                break;
        }
        _c.Invalidate();
    }

    /// <summary>The drag of the selection frame's handle so far, as the matrix the core gives for it.</summary>
    private void DragTo(Vector2 at)
    {
        _shift = at - _moveStart;
        _matrix = _handle == 9
            ? new[] { 1, 0, 0, 1, _shift.X, _shift.Y }
            : NvCore.InkDragMatrix(FrameRect(_frame0), _handle, _moveStart.X, _moveStart.Y, at.X, at.Y, true);
    }

    private void End(PointerPoint last)
    {
        var mode = _mode;
        _mode = Mode.None;
        var at = V(last);
        switch (mode)
        {
            case Mode.Stroke:
                if (_builder is { } b)
                {
                    try { b.PushMany(Sample(last)); } catch (Exception) { }
                    if (b.PointCount() > 0) _source.AddInkStroke(_pageId, b, _style.Tool, _style.Color);
                    b.Dispose();
                }
                _builder = null; _liveOps = null;
                _reload();
                break;
            case Mode.Erase:
                _track.Add(at.X); _track.Add(at.Y);
                _disc = null;
                if (_track.Count >= 2) _source.EraseInk(_pageId, _track.ToArray(), InkTool.EraserRadius, _partial);
                _reload();
                break;
            case Mode.Lasso:
                _poly.Add(at);
                LassoEnded();
                _poly.Clear();
                break;
            case Mode.Move:
                DragTo(at);   // the release point counts even when the last moves were coalesced away
                MoveEnded(at - _moveStart);
                _shift = default; _matrix = Identity;
                break;
        }
        Status(); _c.Invalidate();
    }

    /// <summary>The gesture was interrupted (a tool change, lost capture): nothing is written.</summary>
    private void Cancel()
    {
        if (_mode == Mode.None) return;
        _mode = Mode.None;
        _builder?.Dispose(); _builder = null; _liveOps = null; _disc = null; _poly.Clear(); _shift = default; _matrix = Identity;
        _under.Translate(new(), 0, 0); _over.Translate(new(), 0, 0);
        Status(); _c.Invalidate();
    }

    private void DrawLive()
    {
        try { _liveOps = _builder?.Preview(Array.Empty<float>()); } catch (Exception) { _liveOps = null; }
    }

    private void LassoEnded()
    {
        float x0 = float.MaxValue, y0 = float.MaxValue, x1 = float.MinValue, y1 = float.MinValue;
        foreach (var p in _poly) { x0 = Math.Min(x0, p.X); x1 = Math.Max(x1, p.X); y0 = Math.Min(y0, p.Y); y1 = Math.Max(y1, p.Y); }
        var tap = _poly.Count < 3 || Math.Sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)) < 6;
        IReadOnlyList<string> ids = tap
            ? _source.InkHitPoint(_pageId, (x0 + x1) / 2, (y0 + y1) / 2, 6)
            : _source.InkHitLasso(_pageId, _poly.SelectMany(p => new[] { p.X, p.Y }).ToArray());
        if (tap)   // a tap picks the top stroke only
        {
            var top = ids.OrderBy(id => _strokes.FindIndex(s => s.Id == id)).LastOrDefault();
            ids = top is null ? Array.Empty<string>() : new[] { top };
        }
        SetSelection(ids.ToHashSet());
    }

    private void MoveEnded(Vector2 d)
    {
        var ids = _selected.ToList();
        var matrix = _matrix;
        _last = $"h{_handle}/m{string.Join(' ', matrix.Select(v => v.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture)))}";
        _under.Translate(new(), 0, 0); _over.Translate(new(), 0, 0);
        if (ids.Count == 0 || (_handle == 9 ? d.Length() < 1 : matrix.Length < 6 || matrix.SequenceEqual(Identity))) return;
        if (_handle == 9)
        {
            if (_source.MoveInkStrokes(_pageId, ids, d.X, d.Y) is not { } moved) return;
            // the moved strokes have new ids: the selection follows them
            var map = moved.ToDictionary(m => m.OldId, m => m.NewId);
            _selected = ids.Select(id => map.GetValueOrDefault(id, id)).ToHashSet();
        }
        else
        {
            // resize or rotate: the core's transform of the frame drag, one edit; the new strokes are the selection
            if (_source.TransformInk(_pageId, ids, matrix) is not { } made) return;
            _selected = made.ToHashSet();
        }
        _reload();
    }

    /// <summary>Runs a selection edit and keeps the strokes it made selected.</summary>
    private void SelectionEdit(Func<List<string>, IReadOnlyList<string>?> edit)
    {
        if (_selected.Count == 0) return;
        if (edit(_selected.ToList()) is not { } made) return;
        _selected = made.ToHashSet();
        _reload();
    }

    private void Recolor(uint rgb) => SelectionEdit(ids =>
    {
        // pens and highlighters keep their own alpha: one edit per kind present
        var all = new List<string>();
        foreach (var hl in new[] { false, true })
        {
            var of = InkRules.OfKind(_strokes, _selected, hl);
            if (of.Count == 0) continue;
            if (_source.RestyleInk(_pageId, of, InkRules.Recolor(rgb, hl)) is not { } made) return null;
            all.AddRange(made);
        }
        return all.Count == 0 ? null : all;
    });

    private static Matrix3x2 ToMatrix(float[] m) => m.Length < 6 ? Matrix3x2.Identity : new Matrix3x2(m[0], m[1], m[2], m[3], m[4], m[5]);

    /// <summary>The part of the selection frame at a point: a handle (the core's reach test), else the body, also a little outside the frame.</summary>
    private static byte? HandleAt((float X0, float Y0, float X1, float Y1) f, Vector2 at)
    {
        if (NvCore.InkHandleAt(FrameRect(f), at.X, at.Y, 10, 1) is { } h) return h;
        return at.X >= f.X0 - 12 && at.X <= f.X1 + 12 && at.Y >= f.Y0 - 12 && at.Y <= f.Y1 + 12 ? (byte)9 : null;
    }

    private static InkRect FrameRect((float X0, float Y0, float X1, float Y1) f) => new(f.X0, f.Y0, f.X1, f.Y1);

    private void DeleteSelected()
    {
        if (_selected.Count == 0) return;
        _source.DeleteInkStrokes(_pageId, _selected.ToList());
        SetSelection(new());
        _reload();
    }

    private void OnKey(object sender, KeyRoutedEventArgs e)
    {
        if ((e.Key == VirtualKey.Delete || e.Key == VirtualKey.Back) && _selected.Count > 0) { DeleteSelected(); e.Handled = true; }
        else if (e.Key == VirtualKey.Escape && _selected.Count > 0) { SetSelection(new()); e.Handled = true; }
    }

    private void SetSelection(HashSet<string> ids)
    {
        _selected = ids;
        if (ids.Count == 0) ClearActions();
        else
        {
            _tool.DeleteSelection = DeleteSelected;
            _tool.DuplicateSelection = () => SelectionEdit(i => _source.DuplicateInk(_pageId, i, 16, 16));
            _tool.BringSelectionToFront = () => SelectionEdit(i => _source.InkToFront(_pageId, i));
            _tool.SendSelectionToBack = () => SelectionEdit(i => _source.InkToBack(_pageId, i));
            _tool.RecolorSelection = Recolor;
        }
        _tool.SetSelectionCount(ids.Count);
        Status(); _c.Invalidate();
    }

    private void ClearActions()
    {
        _tool.DeleteSelection = null; _tool.DuplicateSelection = null; _tool.BringSelectionToFront = null; _tool.SendSelectionToBack = null; _tool.RecolorSelection = null;
    }

    private static Rect Inflate(Rect r, double d) => new(r.X - d, r.Y - d, r.Width + 2 * d, r.Height + 2 * d);

    // ---- drawing: the live stroke, the eraser's disc, the lasso loop and the selection frame ---------------------------------------

    private void Draw(CanvasControl sender, CanvasDrawEventArgs args)
    {
        var ds = args.DrawingSession;
        var accent = ((SolidColorBrush)ThemeBrushes.Get("Accent", this)).Color;
        if (_liveOps is { Length: > 0 } ops)
        {
            try { using var g = InkGeometry.Build(ds, ops); ds.FillGeometry(g, InkGeometry.Color(_style.Color, _dark)); } catch (Exception) { }
        }
        using var dash = new CanvasStrokeStyle { DashStyle = CanvasDashStyle.Dash };
        if (_disc is { } c) ds.DrawCircle(c, InkTool.EraserRadius, global::Windows.UI.Color.FromArgb(160, 128, 128, 128), 1);
        if (_mode == Mode.Lasso && _poly.Count > 1)
            for (var i = 1; i < _poly.Count; i++) ds.DrawLine(_poly[i - 1], _poly[i], accent, 1.5f, dash);
        if (_selected.Count > 0 && InkRules.Frame(_strokes, _selected) is { } fr)
        {
            var frame = FrameRect(fr);
            // while a handle is dragged the frame follows it (the box around the transformed frame)
            if (_mode == Mode.Move && NvCore.InkTransformedFrame(frame, _matrix) is { } tf) frame = tf;
            var o = Inflate(new Rect(frame.MinX, frame.MinY, frame.MaxX - frame.MinX, frame.MaxY - frame.MinY), 3);
            ds.DrawRectangle(o, accent, 1.5f, dash);
            var white = global::Windows.UI.Color.FromArgb(255, 255, 255, 255);
            var rot = NvCore.InkHandlePosition(frame, 8, 1);
            if (rot.Length >= 2) { var top = NvCore.InkHandlePosition(frame, 1, 1); ds.DrawLine(top[0], top[1] - 3, rot[0], rot[1], accent, 1); ds.FillCircle(rot[0], rot[1], 5, white); ds.DrawCircle(rot[0], rot[1], 5, accent, 1.5f); }
            for (byte h = 0; h < 8; h++)
            {
                var p = NvCore.InkHandlePosition(frame, h, 1);
                if (p.Length < 2) continue;
                var sq = new Rect(p[0] - 4, p[1] - 4, 8, 8);
                ds.FillRectangle(sq, white); ds.DrawRectangle(sq, accent, 1.5f);
            }
        }
    }
}
