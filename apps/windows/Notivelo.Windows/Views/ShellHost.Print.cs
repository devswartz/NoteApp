using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// Print section / notebook: "All pages" or "Contents only" (the web's printWithContentsChoice, printSection, printNotebook, printContents).
internal sealed partial class TreeActions
{
    public void PrintNotebook(Notebook nb) => Ask(true, nb.Name, PrintPlan.ContentsOf(nb), PrintPlan.PageIds(nb, S.LockState.Unlocked));

    public void PrintSection(Section s) => Ask(false, s.Name, PrintPlan.ContentsOf(s), PrintPlan.PageIds(s, S.LockState.Unlocked));

    private void Ask(bool notebook, string name, ContentsNode contents, List<string> ids)
    {
        var kind = notebook ? "notebook" : "section";
        Dialogs.Choose(O, "Print " + kind, PrintPlan.Question(notebook, name), "All pages", "Contents only", all =>
        {
            if (!all)
            {
                if (contents.Children.Count == 0) { _h.Toast($"This {kind} has nothing to list yet"); return; }
                _ = PagePrint.PrintAsync(_h, new PrintJob(name + " contents", new PrintDoc[] { new PrintContentsDoc(contents) }));
            }
            else _ = PrintPages(ids, name, PrintPlan.NothingToPrint(notebook));
        });
    }

    /// <summary>Every page in order, each starting on a new sheet; a progress toast counts them on large sections.</summary>
    private async Task PrintPages(List<string> ids, string name, string empty)
    {
        if (ids.Count == 0) { _h.Toast(empty); return; }
        var docs = new List<PrintDoc>();
        for (var i = 0; i < ids.Count; i++)
        {
            if (ids.Count > 5 && i % 4 == 0) _h.Toast($"Preparing to print… {i} of {ids.Count} pages");
            if (await S.BuildPrintDoc(ids[i]) is { } d) docs.Add(d);
        }
        if (docs.Count == 0) { _h.Toast("Couldn't read those pages to print", true); return; }
        await PagePrint.PrintAsync(_h, new PrintJob(name, docs));
    }
}
