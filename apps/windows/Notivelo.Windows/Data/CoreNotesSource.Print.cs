using System.Globalization;
using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// Print and PDF over the core: a page's stored document (the live page's, or the server's last copy) read with read_page and drawn as print blocks.
internal sealed partial class CoreNotesSource
{
    private PTask? PrintTask(string id)
    {
        var t = _tasks.FirstOrDefault(x => x.Id == id);
        if (t is null || t.Locked) return null;
        var due = t.DueDate is { } d ? PrintFormat.Due(d, t.DueTime, Today()) : null;
        var who = t.AssigneeId is null ? null : t.AssigneeId == _user.Id ? _user.Name : _members.FirstOrDefault(m => m.Id == t.AssigneeId)?.Name;
        return new PTask(t.Title, t.Done, PrintFormat.TaskMeta(due, who, t.Priority));
    }

    private string SectionPathOf(string sectionId)
    {
        if (_tree is null) return "";
        var chain = new List<string>();
        string? nbId = null;
        for (var cur = _tree.Sections.FirstOrDefault(s => s.Id == sectionId); cur is not null;)
        {
            chain.Insert(0, cur.Name); nbId = cur.NotebookId;
            cur = cur.ParentId is { } p ? _tree.Sections.FirstOrDefault(s => s.Id == p) : null;
        }
        var nb = nbId is null ? null : _tree.Notebooks.FirstOrDefault(n => n.Id == nbId)?.Name;
        return string.Join(" › ", new[] { nb }.Concat(chain).Where(s => !string.IsNullOrEmpty(s)));
    }

    public async Task<PrintPageDoc?> BuildPrintDoc(string pageId)
    {
        if (PageLockedNow(pageId)) return null; // a locked page never prints while the locked notes are locked (they may have locked since the print was asked for)
        try
        {
            byte[] bytes;
            if (LivePageOf(pageId) is { } live) bytes = await Task.Run(() => live.Document());
            else bytes = await _session.CallAsync(c => c.PageDocument(pageId));
            var info = await Task.Run(() => N.NvCore.ReadPage(bytes));
            var meta = _tree?.Pages.FirstOrDefault(p => p.Id == pageId);
            var shared = meta is null ? _shared.FirstOrDefault(s => s.Id == pageId) : null;
            var title = meta?.Title ?? shared?.Title ?? "";
            var icon = meta?.Icon is { Length: > 0 } i ? i : shared?.Icon;
            DateTime? updated = meta is not null && DateTime.TryParse(meta.UpdatedAt, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var u) ? u.ToLocalTime() : null;
            var sub = PrintFormat.Sub(meta is null ? "" : SectionPathOf(meta.SectionId), updated);

            var content = new PrintContent(PrintTask, id => PageTitleOf(id));
            var boxes = new List<PBox>();
            // a legacy document page (content in `default`): one wide box above everything
            if (info.Content.FirstOrDefault(c => c.BoxId is null) is { } def && def.Nodes.Length > 0)
            {
                var blocks = content.Blocks(def.Nodes);
                if (!Empty(blocks)) boxes.Add(new PBox("default", 0, -1, 1, true, 0, blocks));
            }
            if (info.Kind == N.PageKind.Canvas)
                foreach (var b in info.Boxes)
                {
                    var blocks = content.Blocks(info.Content.FirstOrDefault(c => c.BoxId == b.Id)?.Nodes ?? Array.Empty<N.ContentNode>());
                    if (!Empty(blocks)) boxes.Add(new PBox(b.Id, b.X, b.Y, b.W, b.Wide, PrintFlow.EstimateHeight(blocks), blocks));
                }
            // PDF printouts (docs/design/pdf-printout.md): each printed page's image at the paper's width, where it sits on the canvas among the boxes
            foreach (var po in await Task.Run(() => N.NvCore.ReadPrintouts(bytes)))
                if (po.Src.Length > 0) boxes.Add(PrintoutBox(po));
            List<PInk>? ink = null;
            if (pageId == _openId && InkOf(pageId) is { Count: > 0 } strokes)
                ink = strokes.Select(s => new PInk(s.Ops, s.Color, s.MinX, s.MinY, s.MaxX, s.MaxY)).ToList();
            return new PrintPageDoc(pageId, title, icon, sub, boxes, false, ink);
        }
        catch (Exception) { return null; }
    }

    /// <summary>A printed PDF page as a wide box of one picture, as wide as the paper allows (<see cref="PImage.Width"/> beyond any paper), named for its file and page.</summary>
    internal static PBox PrintoutBox(N.PagePrintout po)
    {
        var alt = po.Pages > 1 ? $"{po.Name} ({po.Page} / {po.Pages})" : po.Name;
        return new PBox("printout:" + po.Id, po.X, po.Y, Math.Max(1, po.W), true, Math.Max(1, po.H), new PBlock[] { new PImage(po.Src, alt, PImage.PaperWide, po.H > 0 && po.W > 0 ? PImage.PaperWide * po.H / po.W : 0) });
    }

    /// <summary>A box with nothing in it (no text, no object) prints nothing.</summary>
    internal static bool Empty(IReadOnlyList<PBlock> blocks) => blocks.All(b => b is PText { Marker: null, Check: null } t && t.Plain.Trim().Length == 0);
}
