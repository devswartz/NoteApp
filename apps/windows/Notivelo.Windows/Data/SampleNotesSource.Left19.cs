using Notivelo.Windows.Text;

namespace Notivelo.Windows.Data;

// left19: Import Markdown on the offline test page: the file's lines (marks dropped) become one new box, as the core's importMarkdownFile adds one box; a "# Title" names an untitled page.
public sealed partial class SampleNotesSource
{
    public async Task<PageToolResult<MarkdownImportResult>> ImportMarkdown(string pageId, string markdown, bool namePage, double y)
    {
        if (!CanEditBoxes(pageId) || !_pages.TryGetValue(pageId, out var p)) return PageToolResult<MarkdownImportResult>.Fail(MarkdownImportRules.NeedsCanvas);
        var lines = markdown.Replace("\r\n", "\n").Split('\n').ToList();
        string? title = null;
        var first = lines.FindIndex(l => l.Trim().Length > 0);
        if (first >= 0 && lines[first].StartsWith("# ")) { title = lines[first][2..].Trim(); lines.RemoveRange(0, first + 1); }
        var named = namePage && title is { Length: > 0 };
        if (title is { Length: > 0 } && !named) lines.Insert(0, title);
        var text = string.Join("\n", lines.Select(l => l.TrimStart('#', ' ', '-', '*', '>')).Where(l => l.Trim().Length > 0));
        if (text.Length == 0 && !named) return new PageToolResult<MarkdownImportResult>(new MarkdownImportResult(null, null));
        string? id = null;
        if (text.Length > 0)
        {
            id = "n" + Guid.NewGuid().ToString("N")[..8];
            _seedText[id] = text;
            var list = p.Boxes.ToList();
            var front = list.Select(b => b.Z).DefaultIfEmpty(0).Max();
            list.Add(new CanvasBox(0, Math.Round(y), 360, false, new BoxBlock[] { new(BlockKind.Paragraph, text) }, "box:" + id, id, front + 1));
            _pages[pageId] = p with { Boxes = list };
            Log("markdown import " + id);
            Raise();
        }
        if (named) await Rename(TreeKind.Page, pageId, title!);
        return new PageToolResult<MarkdownImportResult>(new MarkdownImportResult(named ? title : null, id));
    }
}
