using Notivelo.Windows.Text;
using Tsk = System.Threading.Tasks.Task;

namespace Notivelo.Windows.Data;

// Print and PDF for the offline sample: the page's blocks as print blocks.
public sealed partial class SampleNotesSource
{
    public Task<PrintPageDoc?> BuildPrintDoc(string pageId)
    {
        var page = Overlay(_pages.GetValueOrDefault(pageId));
        if (page is null || page.State == PageState.Locked) return Tsk.FromResult<PrintPageDoc?>(null);
        return Tsk.FromResult<PrintPageDoc?>(PrintBlocksOf(page));
    }

    internal static PrintPageDoc PrintBlocksOf(NotePage page)
    {
        var boxes = new List<PBox>();
        var n = 0;
        foreach (var b in page.Boxes)
        {
            var blocks = b.Blocks.Select(Block).ToList();
            if (!CoreNotesSource.Empty(blocks)) boxes.Add(new PBox(b.Id ?? "box" + n, b.X, b.Y, b.Width, b.Wide, PrintFlow.EstimateHeight(blocks), blocks));
            n++;
        }
        var path = string.Join(" › ", new[] { page.NotebookName }.Concat(page.SectionPath).Where(s => !string.IsNullOrEmpty(s)));
        return new PrintPageDoc(page.Id, page.Title == "Untitled" ? "" : page.Title, page.Emoji, PrintFormat.Sub(path, null), boxes);
    }

    private static IReadOnlyList<PSpan> Spans(BoxBlock b) =>
        b.Spans is { Count: > 0 } s
            ? s.Select(x => new PSpan(x.Text, x.Bold, x.Italic, x.Underline, x.Strike, x.Code, x.Href, x.ColorHex, x.HighlightHex)).ToList()
            : new[] { new PSpan(b.Text) };

    private static PBlock Block(BoxBlock b) => b.Kind switch
    {
        BlockKind.Heading1 => new PText(PKind.H1, Spans(b)),
        BlockKind.Heading2 => new PText(PKind.H2, Spans(b)),
        BlockKind.Heading3 => new PText(PKind.H3, Spans(b)),
        BlockKind.ListItem => new PText(PKind.Paragraph, Spans(b)) { Marker = b.Marker ?? "•", Indent = b.Indent },
        BlockKind.CheckItem => new PText(PKind.Paragraph, Spans(b)) { Check = b.Checked, Indent = b.Indent },
        BlockKind.Quote => new PQuote(new PBlock[] { new PText(PKind.Paragraph, Spans(b)) }),
        BlockKind.Code => new PCode(b.Text),
        BlockKind.Rule => new PRule(),
        BlockKind.Task => b.Task is { } t ? new PTask(t.Title, t.Done, PrintFormat.TaskMeta(t.DueLabel, t.Assignee, t.Priority)) : new PTask("", false, "", true),
        _ => new PText(PKind.Paragraph, Spans(b)) { Indent = b.Indent },
    };
}
