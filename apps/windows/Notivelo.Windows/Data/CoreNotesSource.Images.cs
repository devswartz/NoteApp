using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// Images phase B over the core: which boxes are picture boxes (LivePage.PictureBoxIds) and moving a picture between boxes or onto the canvas
// (LivePage.MoveImage, one undo step of the page). Local edits of the open page's document, like the other box calls.
internal sealed partial class CoreNotesSource
{
    public IReadOnlyList<string> PictureBoxIds(string pageId)
    {
        if (LivePageOf(pageId) is not { } live) return Array.Empty<string>();
        try { return live.PictureBoxIds().ToList(); }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("picture boxes: " + e.Message); return Array.Empty<string>(); }
    }

    public PageToolResult<string> MoveImage(string pageId, string fromBox, uint index, N.ImageTarget to) =>
        BoxCall(pageId, l => l.MoveImage(fromBox, index, to));
}
