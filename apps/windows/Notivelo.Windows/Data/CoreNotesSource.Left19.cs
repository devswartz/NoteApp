using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// left19: Import Markdown over the core's LivePage.ImportMarkdownFile (the engine's reader, the web's rules). One call per file; a "# Title" that names the page renames it afterwards.
internal sealed partial class CoreNotesSource
{
    public async Task<PageToolResult<MarkdownImportResult>> ImportMarkdown(string pageId, string markdown, bool namePage, double y)
    {
        if (_info?.Kind != N.PageKind.Canvas) return PageToolResult<MarkdownImportResult>.Fail(MarkdownImportRules.NeedsCanvas);
        var r = BoxCall(pageId, l => l.ImportMarkdownFile(markdown, namePage, y));
        if (!r.Ok) return PageToolResult<MarkdownImportResult>.Fail(r.Error!);
        var done = r.Value!;
        if (done.Title is { Length: > 0 } title) await Rename(TreeKind.Page, pageId, title);
        return new PageToolResult<MarkdownImportResult>(new MarkdownImportResult(done.Title, done.BoxId));
    }
}
