using Microsoft.UI.Input;
using Notivelo.Windows.Data;
using Windows.Foundation;
using VirtualKey = Windows.System.VirtualKey;

namespace Notivelo.Windows.Controls;

/// <summary>The space beside a picture starts a new box there (docs/design/images.md, section 1, phase A; the web's src/editor/imageBeside.ts).
/// A picture is a block in a box's text, so the blank space to its right still belongs to the box (the page's main box spans the page): a click
/// there only put the caret after the picture. A plain click more than <see cref="BesideImageGap"/> page px past a picture's right edge, level
/// with it and still in the box, makes a new box at that spot, its first line level with the picture's top, the way a click on empty canvas does
/// (PageView.Beside.cs). A click closer to the picture keeps the caret after it (OnPointerPressed).</summary>
internal sealed partial class BoxTextView
{
    /// <summary>Page px right of a picture that still put the caret after it; past this a click starts a box (docs/design/images.md, section 1).</summary>
    public const double BesideImageGap = 48;

    /// <summary>Is (x, y) in the blank band beside <paramref name="picture"/>: level with it, more than <paramref name="gap"/> past its right edge,
    /// and no further right than <paramref name="boxRight"/>? The web's inBesideBand.</summary>
    internal static bool InBesideBand(Rect picture, double boxRight, double x, double y, double gap) =>
        y >= picture.Y && y <= picture.Y + picture.Height && x > picture.X + picture.Width + gap && x <= boxRight;

    /// <summary>A plain left press at <paramref name="pt"/> (this box's text coordinates) beside a top-level picture: the page makes a new box
    /// there and this returns true (the press is taken). False leaves the press to the box as before. Text coordinates are page px (the canvas
    /// isn't zoomed on Windows; XAML's pixels already take the display scale), so the gap needs no scaling here.</summary>
    private bool BesidePictureAt(PointerPoint pt)
    {
        if (!Interactive || _r is not { } r || InkTool.Shared.Inking || !pt.Properties.IsLeftButtonPressed) return false;
        if (Down(VirtualKey.Shift) || Down(VirtualKey.Control) || Down(VirtualKey.Menu) || Down(VirtualKey.LeftWindows) || Down(VirtualKey.RightWindows)) return false;
        var p = pt.Position;
        // on a picture, its resize handles or anything else drawn in the box: not here
        if (HandleAt(p) is not null || MediaAt(p) is not null || _rz is not null) return false;
        foreach (var d in _decos)
        {
            if (d.Kind != DecoKind.Image || d.Line < 0 || d.Line >= r.View.Lines.Length) continue;
            // a picture of the box's own text, not one in a list, a quote, a callout or a task's notes
            if (r.View.Lines[d.Line].Containers.Length != 0) continue;
            if (!InBesideBand(d.Rect, _width, p.X, p.Y, BesideImageGap)) continue;
            return Notivelo.Windows.Views.PageView.Current?.NewBoxBesidePicture(this, _root, p, d.Rect.Y) == true;
        }
        return false;
    }
}
