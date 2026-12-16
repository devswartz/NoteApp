using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Windows.Foundation;

namespace Notivelo.Windows.Views;

// A click well beside a picture starts a new box there (docs/design/images.md, section 1; the box's side is BoxTextView.Beside.cs, the web's
// onBesideImage in src/editor/CanvasEditor.tsx).
internal sealed partial class PageView
{
    /// <summary>A click beside a picture in <paramref name="view"/>'s box: a new box made the way a click on empty canvas makes one (NewBoxFromClick:
    /// the edited box is left, the new one gets the keyboard, one undo step, removed again if left empty), at the click's x, placed so its first
    /// line is level with the picture's top. <paramref name="press"/> and <paramref name="pictureTop"/> are in <paramref name="text"/>'s coordinates
    /// (the box's text). False (nothing done) when the page can't take a box or the view isn't one of this page's boxes.</summary>
    internal bool NewBoxBesidePicture(BoxTextView view, UIElement text, Point press, double pictureTop)
    {
        if (PageId is null || _surface is null || !_source.CanEditBoxes(PageId)) return false;
        if (!_frames.Values.Any(f => ReferenceEquals(f.View, view))) return false;
        Point at, textOrigin, hostOrigin;
        double top;
        try
        {
            GeneralTransform toPage = text.TransformToVisual(_surface);
            at = toPage.TransformPoint(press);
            top = toPage.TransformPoint(new Point(press.X, pictureTop)).Y;
            textOrigin = toPage.TransformPoint(new Point(0, 0));
            hostOrigin = view.Host.TransformToVisual(_surface).TransformPoint(new Point(0, 0));
        }
        catch (Exception) { return false; }
        // where a box's text starts inside it (its border and padding, the same in every box), so the new box's first line sits level with the picture
        var inset = Math.Max(0, textOrigin.Y - hostOrigin.Y);
        // NewBoxAt puts a box's top 12 above the point it is given (the click)
        NewBoxFromClick(new Point(at.X, top - inset + 12));
        return true;
    }
}
