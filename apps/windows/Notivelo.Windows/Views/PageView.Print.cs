using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Print page, print selection, Save as PDF (the web's print.ts: printWithChoice, printSelection, printCurrentPage).
internal sealed partial class PageView
{
    /// <summary>What "Print selection" would print: a picked box (whole), or the selected text of the box being edited (as the editor's clipboard HTML).</summary>
    private readonly record struct Pick(string? BoxId, string? Html);

    private Pick? SelectionNow()
    {
        if (SelectedId is { } id) return new Pick(id, null);
        if (BoxTextView.Target?.SelectionHtml() is { Length: > 0 } html) return new Pick(null, html);
        return null;
    }

    /// <summary>Ctrl+P, the ribbon's Print and the page menu: with something selected, ask whether to print the selection or the whole page; otherwise print the page.</summary>
    public void Print()
    {
        if (PageId is null || Host is null) return;
        if (SelectionNow() is not { } sel) { _ = PrintPageAsync(); return; }
        Dialogs.Choose(Host.Overlay, "Print", sel.BoxId is not null ? "Print the selected box or the whole page?" : "Print the selected text or the whole page?",
            "Print selection", "Whole page", selection => { if (selection) _ = PrintSelectionAsync(sel); else _ = PrintPageAsync(); });
    }

    /// <summary>"Print selection" from a context menu: the selection only.</summary>
    public void PrintSelectionOnly()
    {
        if (PageId is null || Host is null) return;
        if (SelectionNow() is not { } sel) { Host.Toast("Select some text or a box first"); return; }
        _ = PrintSelectionAsync(sel);
    }

    /// <summary>Save the page as a PDF file.</summary>
    public async void ExportPdf()
    {
        if (PageId is null || Host is null) return;
        var host = Host;
        var doc = await _source.BuildPrintDoc(PageId);
        if (doc is null) { host.Toast("Couldn't read the page to export", true); return; }
        await PagePrint.ExportPdfAsync(host, new PrintJob(PrintFormat.JobTitle(doc.Title), new PrintDoc[] { doc }));
    }

    private async Task PrintPageAsync()
    {
        if (PageId is null || Host is null) return;
        var host = Host;
        var doc = await _source.BuildPrintDoc(PageId);
        if (doc is null) { host.Toast("Couldn't read the page to print", true); return; }
        await PagePrint.PrintAsync(host, new PrintJob(PrintFormat.JobTitle(doc.Title), new PrintDoc[] { doc }, PaperColour()));
    }

    /// <summary>The paper's colour for Print: the page's own (light) colour while "Print page colour" is ticked, otherwise white (null).</summary>
    private string? PaperColour() =>
        AppSettings.PrintPageColour && PageId is not null && _source.GetPage(PageId) is { } page && PageTint(page.Colour, Microsoft.UI.Xaml.ElementTheme.Light) is { } c
            ? $"#{c.R:x2}{c.G:x2}{c.B:x2}" : null;

    private PBlock TaskLine(string id) =>
        _source.FindTask(id) is { } t ? new PTask(t.Title, t.Done, PrintFormat.TaskMeta(t.DueLabel, t.Assignee, t.Priority)) : new PTask("", false, "", true);

    private async Task PrintSelectionAsync(Pick sel)
    {
        if (PageId is null || Host is null) return;
        var host = Host;
        PrintPageDoc? doc;
        if (sel.BoxId is { } id)
        {
            doc = await _source.BuildPrintDoc(PageId);
            if (doc is null) { host.Toast("Couldn't read the page to print", true); return; }
            doc = doc with { Selection = true, Sub = null, Ink = null, Boxes = doc.Boxes.Where(b => b.Id == id).ToList() };
        }
        else
        {
            var blocks = PrintHtml.Parse(sel.Html ?? "", TaskLine, _source.PageTitleOf);
            var page = _source.GetPage(PageId);
            var title = page is null || page.Title == "Untitled" ? "" : page.Title;
            doc = new PrintPageDoc(PageId, title, page?.Emoji, null, new[] { new PBox("selection", 0, 0, 1, true, 0, blocks) }, true);
        }
        if (doc.Boxes.Count == 0 || doc.Boxes.All(b => CoreNotesSource.Empty(b.Blocks))) { host.Toast("There is nothing selected to print"); return; }
        await PagePrint.PrintAsync(host, new PrintJob(PrintFormat.JobTitle(doc.Title), new PrintDoc[] { doc }));
    }
}
