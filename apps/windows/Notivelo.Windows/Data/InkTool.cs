namespace Notivelo.Windows.Data;

internal enum InkKind { Select, Pen, Highlighter, Eraser, PartialEraser, Lasso }

/// <summary>The pen toolbar's state (Apple's InkTool): the active tool, the pen's and highlighter's colour and width (remembered per user),
/// whether the pen row is open. The tool itself is not remembered: a page opens ready to type.</summary>
internal sealed class InkTool
{

    public readonly record struct Swatch(string Name, uint Hex);

    public static readonly Swatch[] PenColors =
    {
        new("Black", 0x1F2328), new("Blue", 0x1D4ED8), new("Red", 0xDC2626), new("Green", 0x15803D), new("Purple", 0x7E22CE),
    };
    public static readonly Swatch[] HighlighterColors = { new("Yellow", 0xFACC15), new("Green", 0x4ADE80), new("Blue", 0x60A5FA), new("Pink", 0xF472B6) };
    /// <summary>Base widths in page points at pressure 0.5.</summary>
    public static readonly float[] PenWidths = { 1.5f, 2.5f, 4f };
    public static readonly float[] HighlighterWidths = { 12f, 18f, 26f };
    public static readonly string[] WidthNames = { "Fine", "Medium", "Thick" };
    public const float EraserRadius = 8f;
    public const double HighlighterAlpha = 0.35;

    /// <summary>Declared after the static tables: its field initialisers read them.</summary>
    public static readonly InkTool Shared = new();

    /// <summary>Raised on any change of tool, colour, width, bar or selection count.</summary>
    public event Action? Changed;

    public InkKind Kind { get; private set; } = InkKind.Select;
    public bool BarOpen { get; private set; }
    public uint PenColor { get; private set; } = AppSettings.PenColor ?? PenColors[0].Hex;
    public float PenWidth { get; private set; } = AppSettings.PenWidth ?? PenWidths[1];
    public uint HighlighterColor { get; private set; } = AppSettings.HighlighterColor ?? HighlighterColors[0].Hex;
    public float HighlighterWidth { get; private set; } = AppSettings.HighlighterWidth ?? HighlighterWidths[1];
    /// <summary>Strokes the lasso holds, and what deletes them (set by the page that shows them).</summary>
    public int SelectionCount { get; private set; }
    public Action? DeleteSelection { get; set; }
    /// <summary>The selection's other actions (set by the page like <see cref="DeleteSelection"/>): copy, restack, colour (0xRRGGBB).</summary>
    public Action? DuplicateSelection { get; set; }
    public Action? BringSelectionToFront { get; set; }
    public Action? SendSelectionToBack { get; set; }
    public Action<uint>? RecolorSelection { get; set; }

    /// <summary>A tool that takes the pointer (everything but select, with the bar open).</summary>
    public bool Inking => BarOpen && Kind != InkKind.Select;

    public void SetKind(InkKind k) { Kind = k; if (k != InkKind.Lasso) SelectionCount = 0; Changed?.Invoke(); }

    public void ToggleBar()
    {
        BarOpen = !BarOpen;
        if (BarOpen) { if (Kind == InkKind.Select) Kind = InkKind.Pen; }
        else { Kind = InkKind.Select; SelectionCount = 0; }
        Changed?.Invoke();
    }

    public void SetPenColor(uint c) { PenColor = c; AppSettings.PenColor = c; Changed?.Invoke(); }
    public void SetHighlighterColor(uint c) { HighlighterColor = c; AppSettings.HighlighterColor = c; Changed?.Invoke(); }
    public void SetPenWidth(float w) { PenWidth = w; AppSettings.PenWidth = w; Changed?.Invoke(); }
    public void SetHighlighterWidth(float w) { HighlighterWidth = w; AppSettings.HighlighterWidth = w; Changed?.Invoke(); }
    public void SetSelectionCount(int n) { if (SelectionCount != n) { SelectionCount = n; Changed?.Invoke(); } }

    /// <summary>The style a new stroke gets: tool number (0 pen, 1 highlighter), 0xRRGGBBAA, base width; null for tools that don't draw.</summary>
    public (byte Tool, uint Color, float Width)? StrokeStyle => Kind switch
    {
        InkKind.Pen => (0, Pack(PenColor, 1), PenWidth),
        InkKind.Highlighter => (1, Pack(HighlighterColor, HighlighterAlpha), HighlighterWidth),
        _ => null,
    };

    /// <summary>0xRRGGBB and an alpha to 0xRRGGBBAA.</summary>
    public static uint Pack(uint rgb, double alpha) => (rgb << 8) | (uint)Math.Round(Math.Clamp(alpha, 0, 1) * 255);
}

/// <summary>The pure parts of the ink input and selection edits (no UI): pen tilt as the core wants it, matrices, recolouring.</summary>
internal static class InkRules
{
    /// <summary>Windows pen tilt (XTilt, YTilt in degrees, -90..90 from vertical) to the core's altitude (radians above the surface, π/2 upright) and azimuth
    /// (radians, the direction the pen leans). An upright pen (0, 0) is π/2 and 0, as a device without tilt reports.</summary>
    public static (double Altitude, double Azimuth) Tilt(double xDeg, double yDeg)
    {
        var tx = Math.Tan(Math.Clamp(xDeg, -89.9, 89.9) * Math.PI / 180);
        var ty = Math.Tan(Math.Clamp(yDeg, -89.9, 89.9) * Math.PI / 180);
        var lean = Math.Atan(Math.Sqrt(tx * tx + ty * ty));
        return (Math.PI / 2 - lean, lean < 1e-9 ? 0 : Math.Atan2(ty, tx));
    }

    /// <summary>The colour a recoloured stroke gets: the chosen swatch with the stroke's own kind of alpha (a highlighter stays see-through).</summary>
    public static uint Recolor(uint rgb, bool highlighter) => InkTool.Pack(rgb, highlighter ? InkTool.HighlighterAlpha : 1);

    /// <summary>The ids of the selected strokes that are (or are not) highlighters, in the order given.</summary>
    public static List<string> OfKind(IEnumerable<InkStroke> strokes, IReadOnlySet<string> selected, bool highlighter) =>
        strokes.Where(s => selected.Contains(s.Id) && s.Highlighter == highlighter).Select(s => s.Id).ToList();

    /// <summary>The selection frame (union of the strokes' boxes) or null.</summary>
    public static (float X0, float Y0, float X1, float Y1)? Frame(IEnumerable<InkStroke> strokes, IReadOnlySet<string> selected)
    {
        float x0 = float.MaxValue, y0 = float.MaxValue, x1 = float.MinValue, y1 = float.MinValue;
        foreach (var s in strokes.Where(s => selected.Contains(s.Id))) { x0 = Math.Min(x0, s.MinX); y0 = Math.Min(y0, s.MinY); x1 = Math.Max(x1, s.MaxX); y1 = Math.Max(y1, s.MaxY); }
        return x0 > x1 ? null : (x0, y0, x1, y1);
    }

    /// <summary>A resize handle drag as a changed width: true when the matrix is more than a move.</summary>
    public static bool IsMoveOnly(float[] m) => m.Length >= 6 && Math.Abs(m[0] - 1) < 1e-6 && Math.Abs(m[3] - 1) < 1e-6 && Math.Abs(m[1]) < 1e-6 && Math.Abs(m[2]) < 1e-6;
}
