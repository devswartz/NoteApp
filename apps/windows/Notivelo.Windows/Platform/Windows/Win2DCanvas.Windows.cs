using System.Numerics;
using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.UI;
using Microsoft.Graphics.Canvas.UI.Xaml;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.Foundation;

namespace Notivelo.Windows.Platform;

/// <summary>The drawing canvas: one CanvasControl as large as the element. A CanvasControl is a single bitmap, and Win2D ends the app (from its own rendering callback)
/// when that is larger than the device's largest one; so an element above that limit, a very tall text box or ink page, gets CanvasControl tiles instead
/// (<see cref="CanvasTiles"/>), only near the visible part, each drawing the whole element moved up and left by its place.</summary>
internal sealed partial class Win2DCanvas : Panel, IDrawCanvas
{
    private sealed class Tile
    {
        public readonly CanvasControl Control = new();
        public Rect Place;
        public TypedEventHandler<CanvasControl, CanvasDrawEventArgs>? OnDraw;
    }

    private Tile? _single;
    private readonly Dictionary<(int Col, int Row), Tile> _tiles = new();
    private double _tileScale;
    private Size _size, _asked;
    private Rect? _visible;
    private XamlRoot? _root;
    private double _scale = 1;
    private Action<IDrawSurface>? _draw;
    private Action? _lost;

    public Win2DCanvas()
    {
        _single = Add(default);
        Loaded += (_, _) =>
        {
            if (_root is not null) _root.Changed -= OnRootChanged;
            _root = XamlRoot;
            if (_root is not null) _root.Changed += OnRootChanged;
            OnScale();
        };
        Unloaded += (_, _) =>
        {
            if (IsLoaded) return;   // moved: the two events can come in either order
            if (_root is not null) _root.Changed -= OnRootChanged;
            _root = null;
        };
    }

    public FrameworkElement Element => this;

    public event Action<IDrawSurface>? Draw { add => _draw += value; remove => _draw -= value; }

    /// <summary>Hooks CreateResources only once someone listens (a CanvasControl without a CreateResources handler draws as before).</summary>
    public event Action? ResourcesLost
    {
        add { if (_lost is null) foreach (var t in All()) t.Control.CreateResources += OnCreateResources; _lost += value; }
        remove { _lost -= value; if (_lost is null) foreach (var t in All()) t.Control.CreateResources -= OnCreateResources; }
    }

    private void OnCreateResources(CanvasControl sender, CanvasCreateResourcesEventArgs args) => _lost?.Invoke();

    public void Invalidate() { foreach (var t in All()) t.Control.Invalidate(); }

    private IEnumerable<Tile> All() => _single is { } s ? _tiles.Values.Prepend(s) : _tiles.Values;

    private Tile Add(Rect place)
    {
        var t = new Tile { Place = place };
        t.OnDraw = (c, e) =>
        {
            RefuseForTest(c);
            _draw?.Invoke(t.Place.X == 0 && t.Place.Y == 0 ? new Win2DSurface(e.DrawingSession) : new Win2DTileSurface(e.DrawingSession, new Vector2((float)t.Place.X, (float)t.Place.Y)));
        };
        t.Control.Draw += t.OnDraw;
        if (_lost is not null) t.Control.CreateResources += OnCreateResources;
        Children.Add(t.Control);
        return t;
    }

    private void Remove(Tile t)
    {
        t.Control.Draw -= t.OnDraw;   // Win2D's control isn't seen by the garbage collector: no cycle through the handlers
        if (_lost is not null) t.Control.CreateResources -= OnCreateResources;
        Children.Remove(t.Control);
    }

    // ---- layout: before a CanvasControl can get a size above the limit ------------------------------------------------------------

    protected override Size MeasureOverride(Size available)
    {
        // the size it is going to get, in every use here; should the layout give another one, Arrange has the last word, and the same question isn't a reason to split again
        if (available != _asked && double.IsFinite(available.Width) && double.IsFinite(available.Height)) _size = available;
        _asked = available;
        Split(_size);
        if (_single is { } s)
        {
            s.Control.Measure(available);
            return s.Control.DesiredSize;
        }
        foreach (var t in _tiles.Values) t.Control.Measure(new Size(t.Place.Width, t.Place.Height));
        return new Size(0, 0);
    }

    protected override Size ArrangeOverride(Size size)
    {
        if (Math.Abs(size.Width - _size.Width) >= 1 || Math.Abs(size.Height - _size.Height) >= 1) Split(_size = size);
        if (_single is { } s) s.Control.Arrange(new Rect(0, 0, size.Width, size.Height));
        foreach (var t in _tiles.Values)
        {
            t.Control.Measure(new Size(t.Place.Width, t.Place.Height));
            t.Control.Arrange(t.Place);
        }
        return size;
    }

    /// <summary>One control, or the tiles near the visible part, for this size.</summary>
    private void Split(Size size)
    {
        var scale = Scale();
        // the device is only asked about sizes that not every device can hold
        var limit = CanvasTiles.Px(Math.Max(size.Width, size.Height), scale) <= Math.Min(CanvasTiles.EveryDevice, TestLimit ?? int.MaxValue) ? CanvasTiles.Largest : Limit();
        if (!CanvasTiles.Needed(size.Width, size.Height, scale, limit, _single is null))
        {
            if (_single is not null) return;
            EffectiveViewportChanged -= OnViewport;
            _visible = null;
            foreach (var t in _tiles.Values) Remove(t);
            _tiles.Clear();
            Background = null;
            _single = Add(default);
            return;
        }
        if (_single is { } one)
        {
            Remove(one);
            _single = null;
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent);   // the pointer meets this element, not the tiles: one coming or going under a still pointer is no pointer move
            EffectiveViewportChanged += OnViewport;
        }
        if (_tileScale != scale)
        {
            foreach (var t in _tiles.Values) Remove(t);
            _tiles.Clear();
            _tileScale = scale;
        }
        var side = CanvasTiles.Side(scale, limit);
        var (cols, rows) = Near(size, side);
        foreach (var k in _tiles.Keys.Where(k => k.Col < cols.First || k.Col > cols.Last || k.Row < rows.First || k.Row > rows.Last).ToList())
        {
            Remove(_tiles[k]);
            _tiles.Remove(k);
        }
        for (var row = rows.First; row <= rows.Last; row++)
            for (var col = cols.First; col <= cols.Last; col++)
            {
                double x = col * side, y = row * side;
                var place = new Rect(x, y, Math.Max(0, Math.Min(side, size.Width - x)), Math.Max(0, Math.Min(side, size.Height - y)));
                if (_tiles.TryGetValue((col, row), out var t)) t.Place = place;
                else
                {
                    _tiles[(col, row)] = t = Add(place);
                    t.Control.IsHitTestVisible = false;
                }
            }
    }

    private ((int First, int Last) Cols, (int First, int Last) Rows) Near(Size size, double side)
    {
        var v = _visible is { IsEmpty: false } seen ? seen : new Rect(0, 0, 1, 1);
        return (CanvasTiles.Range(v.Left, v.Right, v.Width / 2, size.Width, side), CanvasTiles.Range(v.Top, v.Bottom, v.Height / 2, size.Height, side));
    }

    private void OnViewport(FrameworkElement sender, EffectiveViewportChangedEventArgs e)
    {
        _visible = e.EffectiveViewport;
        if (_single is not null) return;
        var (cols, rows) = Near(_size, CanvasTiles.Side(Scale(), Limit()));
        for (var row = rows.First; row <= rows.Last; row++)
            for (var col = cols.First; col <= cols.Last; col++)
                if (!_tiles.ContainsKey((col, row))) { InvalidateMeasure(); return; }   // tiles out of the way go with the next change
    }

    // ---- scale --------------------------------------------------------------------------------------------------------------------

    private double Scale() => XamlRoot?.RasterizationScale is > 0 and var s ? s : _scale;

    private void OnRootChanged(XamlRoot sender, XamlRootChangedEventArgs args) => OnScale();

    /// <summary>A new scale reaches the controls at once, but the layout only after their next drawing: until then one that would be above the limit keeps the old resolution.</summary>
    private void OnScale()
    {
        var scale = Scale();
        if (scale == _scale) return;
        var old = _scale;
        _scale = scale;
        var again = _single is null;
        foreach (var t in All())
        {
            var c = t.Control;
            if (CanvasTiles.Px(Math.Max(c.ActualWidth, c.ActualHeight), scale) is > CanvasTiles.EveryDevice and var px && px > Limit())
            {
                c.DpiScale = (float)(c.DpiScale * old / scale);
                again = true;
            }
            else if (c.DpiScale != 1) c.DpiScale = 1;
        }
        if (again) InvalidateMeasure();
    }

    // ---- the limit ----------------------------------------------------------------------------------------------------------------

    private static int Limit()
    {
        if (TestLimit is { } test) return test;
        try { return Math.Clamp(CanvasDevice.GetSharedDevice().MaximumBitmapSizeInPixels, CanvasTiles.EveryDevice, CanvasTiles.Largest); }
        catch (Exception) { return CanvasTiles.EveryDevice; }   // a lost device: small tiles fit any
    }

    /// <summary>UI tests only (NOTIVELO_SOURCE set): a lower limit, NOTIVELO_TEST_MAX_BITMAP, as the device of a CI machine has none; above it the canvas is refused as
    /// Win2D does, with the same error from inside the same callback.</summary>
    private static readonly int? TestLimit = Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") is { Length: > 0 }
        && int.TryParse(Environment.GetEnvironmentVariable("NOTIVELO_TEST_MAX_BITMAP"), out var n) && n >= 256 ? n : null;

    private static void RefuseForTest(CanvasControl c)
    {
        if (TestLimit is { } limit && Math.Max(c.Size.Width, c.Size.Height) * c.Dpi / 96 > limit + 0.5)
            throw new ArgumentException($"Cannot create CanvasImageSource sized {c.Size.Width:0} x {c.Size.Height:0}; MaximumBitmapSizeInPixels for this device is {limit}.");
    }
}

/// <summary>The surface of a tile: the drawing code sees the whole element's coordinates, also when it sets a transform.</summary>
internal sealed class Win2DTileSurface : Win2DSurface, IDrawSurface
{
    private readonly Matrix3x2 _in, _out;

    public Win2DTileSurface(CanvasDrawingSession ds, Vector2 origin) : base(ds)
    {
        _in = Matrix3x2.CreateTranslation(-origin);
        _out = Matrix3x2.CreateTranslation(origin);
        ds.Transform = _in;
    }

    public new Matrix3x2 Transform { get => Ds.Transform * _out; set => Ds.Transform = value * _in; }
}
