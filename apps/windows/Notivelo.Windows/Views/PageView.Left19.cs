using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

// left19: Import Markdown into the open canvas page (the page menu's "Import Markdown…" and the Notes ribbon's Import menu). Each file becomes one new box under the others
// (the core's importMarkdownFile); the first file's "# Title" names an untitled page. The toast says "Imported <file name>" as the web's does.
internal sealed partial class PageView
{
    /// <summary>The page's lowest box bottom plus 24 (page px), where the next imported box starts.</summary>
    private double NextImportY() =>
        MarkdownImportRules.NextY(_frames.Values.Where(f => f.Box is not null && f.View.IsLoaded).Select(f => (f.Box!.Y, f.View.ActualHeight)));

    /// <summary>Wait (at most about two seconds) until the new box is on screen with its height, so the next file lands under it.</summary>
    private async Task WaitForBox(string boxId)
    {
        for (var i = 0; i < 40; i++)
        {
            if (_frames.Values.Any(f => f.Box?.Id == boxId && f.View.IsLoaded && f.View.ActualHeight > 0)) return;
            await Task.Delay(50);
        }
    }

    /// <summary>Import the files, in order, into the page that is open. Stops at the first error (its words in a toast).</summary>
    internal async Task ImportMarkdownFiles(IReadOnlyList<PickedFile> files)
    {
        if (PageId is not { } id || Host is not { } host || files.Count == 0) return;
        if (!_source.CanEditBoxes(id)) { host.Toast(MarkdownImportRules.NeedsCanvas, true); return; }
        for (var i = 0; i < files.Count; i++)
        {
            if (PageId != id) return;
            try
            {
                var text = MarkdownImportRules.Decode(await files[i].Read());
                var r = await _source.ImportMarkdown(id, text, MarkdownImportRules.NamesPage(i, _source.PageTitleOf(id)), NextImportY());
                if (!r.Ok) { host.Toast(r.Error!, true); return; }
                if (r.Value is { BoxId: null, Title: null }) { host.Toast(MarkdownImportRules.NothingToImport + ": " + files[i].Name, true); continue; }
                host.Toast(MarkdownImportRules.Imported(files[i].Name));
                if (r.Value!.BoxId is { } box && i < files.Count - 1) await WaitForBox(box);
            }
            catch (Exception e) { host.Toast("Couldn’t import " + files[i].Name + ": " + ErrorText.Message(e), true); return; }
        }
    }

    /// <summary>The page menu: pick the files, then import them into this page.</summary>
    internal static async Task PickAndImport()
    {
        var files = await MediaPicker.PickMarkdownAsync();
        if (files.Count > 0 && Current is { } page) await page.ImportMarkdownFiles(files);
    }
}
