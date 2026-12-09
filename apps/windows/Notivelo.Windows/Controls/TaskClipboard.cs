using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using DT = global::Windows.ApplicationModel.DataTransfer;
using N = Notivelo.Native;

namespace Notivelo.Windows.Controls;

/// <summary>The task clipboard on the Windows clipboard (Apple's TaskPasteboard): the payload JSON under our own format, CF_HTML carrying the same payload
/// in <c>data-nv-clip</c> (what every app of ours and the web read), and plain text for other apps. A cut ends when something else is copied
/// (here or in another app): the clipboard's ContentChanged then no longer finds the cut's payload.</summary>
internal static class TaskClipboard
{
    /// <summary>The registered clipboard format of the payload.</summary>
    public const string Format = "Notivelo.TaskClip";

    private static string? _cutJson;
    private static bool _watching;
    private static Microsoft.UI.Dispatching.DispatcherQueue? _ui;
    private static INotesSource? _source;

    /// <summary>Put tasks on the clipboard through the core (<c>Core.TaskClipboard</c>). False: nothing to put (no ids, or the core said no).</summary>
    public static bool Clip(INotesSource source, N.TaskClipOp op, IReadOnlyList<string> ids, string? fromPage, string? fragment = null)
    {
        if (!NoteTasks.Supported || ids.Count == 0) return false;
        var d = source.ClipTasks(op, ids, fromPage, fragment);
        if (d is null) return false;
        Put(d);
        _source = source;
        if (op == N.TaskClipOp.Cut) { _cutJson = d.Json; NoteTasks.SetCut(ids); Watch(); }
        else if (NoteTasks.Cut.Count > 0) { _cutJson = null; NoteTasks.SetCut(Array.Empty<string>()); }
        return true;
    }

    /// <summary>Esc, or another app took the clipboard: the cut is off; nothing changes.</summary>
    public static void CancelCut(INotesSource source)
    {
        if (NoteTasks.Cut.Count == 0) return;
        _cutJson = null;
        source.CancelTaskCut();
        NoteTasks.SetCut(Array.Empty<string>());
    }

    /// <summary>A paste moved the cut tasks: the cut is done.</summary>
    public static void CutDone()
    {
        _cutJson = null;
        if (NoteTasks.Cut.Count > 0) NoteTasks.SetCut(Array.Empty<string>());
    }

    private static void Put(N.TaskClipData d)
    {
        try
        {
            var p = new DT.DataPackage { RequestedOperation = DT.DataPackageOperation.Copy };
            p.SetText(d.Text);
            if (d.Html.Length > 0) p.SetHtmlFormat(CfHtml.Create(d.Html));
            p.SetData(Format, d.Json);
            DT.Clipboard.SetContent(p);
            try { DT.Clipboard.Flush(); } catch { }
        }
        catch (Exception) { /* the clipboard is busy: nothing to paste later */ }
    }

    /// <summary>Our task clipboard format is on the clipboard (checked without reading it).</summary>
    public static bool HasClip()
    {
        try { return DT.Clipboard.GetContent().Contains(Format); } catch (Exception) { return false; }
    }

    /// <summary>The task clipboard on the clipboard, if there is one (ours, the web's, Apple's or Android's).</summary>
    public static async Task<N.TaskClip?> ReadAsync()
    {
        if (!NoteTasks.Supported) return null;
        try
        {
            var v = DT.Clipboard.GetContent();
            string json = "", html = "";
            if (v.Contains(Format) && await v.GetDataAsync(Format) is string j) json = j;
            if (v.Contains(DT.StandardDataFormats.Html)) html = CfHtml.Fragment(await v.GetHtmlFormatAsync());
            if (json.Length == 0 && !html.Contains("data-nv-clip", StringComparison.Ordinal)) return null;
            return N.NvCore.ReadTaskClip(json, html);
        }
        catch (Exception) { return null; }
    }

    private static void Watch()
    {
        if (_watching) return;
        _watching = true;
        _ui = Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread();
        try { DT.Clipboard.ContentChanged += OnClipboardChanged; } catch (Exception) { }
    }

    private static async void OnClipboardChanged(object? sender, object e)
    {
        if (_cutJson is not { } cut || _source is not { } src) return;
        try
        {
            var v = DT.Clipboard.GetContent();
            var json = v.Contains(Format) ? await v.GetDataAsync(Format) as string : null;
            if (json == cut) return;
        }
        catch (Exception) { return; }
        void Off() { if (_cutJson == cut) CancelCut(src); }
        if (_ui is { } q && !q.HasThreadAccess) q.TryEnqueue(Off); else Off();
    }
}
