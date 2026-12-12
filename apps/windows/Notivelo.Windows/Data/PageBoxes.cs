using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>The boxes a page shows, from the core's <c>PageInfo</c>.
/// A document page is one wide box at the origin (as the web app shows an old single-column page). A canvas page shows its boxes and,
/// when its <c>default</c> fragment still holds content (an old document page's text next to boxes: the core calls the page a canvas as
/// soon as the <c>boxes</c> map has any entry, even an empty box), that content too, as one wide box at the top (as printing does).
/// Without it such a page showed only its empty box: blank on Windows while the text was there.</summary>
internal static class PageBoxes
{
    public const double DocumentWidth = 686;

    public static IReadOnlyList<CanvasBox> Of(N.PageInfo info, ContentMapper mapper)
    {
        var def = info.Content.FirstOrDefault(c => c.BoxId is null)?.Nodes ?? Array.Empty<N.ContentNode>();
        if (info.Kind != N.PageKind.Canvas)
            return new[] { new CanvasBox(0, 0, DocumentWidth, true, mapper.Blocks(def), "default") };
        var list = new List<CanvasBox>();
        if (HasContent(def))
        {
            var z = info.Boxes.Length == 0 ? 0 : info.Boxes.Min(b => b.Z) - 1;
            list.Add(new CanvasBox(0, 0, DocumentWidth, true, mapper.Blocks(def), "default", null, z));
        }
        foreach (var b in info.Boxes)
            list.Add(new CanvasBox(b.X, b.Y, b.W, b.Wide, mapper.Blocks(info.Content.FirstOrDefault(c => c.BoxId == b.Id)?.Nodes ?? Array.Empty<N.ContentNode>()), "box:" + b.Id, b.Id, b.Z));
        return list;
    }

    /// <summary>Anything besides empty paragraphs (text, a list, a task line, an image, a rule ...).</summary>
    public static bool HasContent(IEnumerable<N.ContentNode> nodes) => nodes.Any(n => n.Kind switch
    {
        N.NodeKind.Paragraph => n.Children.Any(c => c.Kind is not N.NodeKind.Text || c.Runs.Any(r => r.Text.Trim().Length > 0)),
        N.NodeKind.Text => n.Runs.Any(r => r.Text.Trim().Length > 0),
        _ => true,
    });
}
