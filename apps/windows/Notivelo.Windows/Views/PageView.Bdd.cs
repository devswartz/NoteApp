using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;

namespace Notivelo.Windows.Views;

/// <summary>The BDD readout of the page on screen (docs/testing/bdd.md section 6): counts, caret, scroll and save state, read from the model the page draws from.
/// <c>title=…;boxes=N;bullets=N;numbered=N;tables=N;images=N;tasks=N;printouts=N;ink=N;saved=0|1;scrollY=N;caret=&lt;boxId&gt;:&lt;line&gt;:&lt;col&gt;|none;caretTask=&lt;taskId&gt;:&lt;offset&gt;|none</c>.
/// Shown only in BDD mode, through <see cref="BddReadout"/>; text a user sees is checked on the real elements, never here.</summary>
internal sealed partial class PageView
{
    internal string BddState()
    {
        var page = PageId is null ? null : _source.GetPage(PageId);
        if (page is null) return "title=;boxes=0;bullets=0;numbered=0;tables=0;images=0;tasks=0;printouts=0;ink=0;saved=1;scrollY=0;caret=none;caretTask=none;locked=0";
        int bullets = 0, numbered = 0, tables = 0, images = 0, tasks = 0;
        string caret = "none", caretTask = "none";
        foreach (var v in _views.Values)
        {
            foreach (var l in v.BddLines)
            {
                if (l.TaskId is not null && l.Kind == "taskRef") tasks++;
                else if (l.Kind == "image") images++;
                if (l.Marker is { Length: > 0 } m)
                {
                    if (m is "•" or "◦" or "▪" or "‣" or "-") bullets++; else numbered++;
                }
            }
            tables += v.BddTables;
        }
        // the caret: the box with the keyboard (BoxTextView.Focused), or a task title being edited in place (the focused element is its field)
        if (BoxTextView.Focused is { BoxId: { } fb } fv && fv.PageId == PageId && fv.BddCaret is { } c) caret = $"{fb}:{c.Line + 1}:{c.Col}";
        try
        {
            if (XamlRoot is { } xr && Microsoft.UI.Xaml.Input.FocusManager.GetFocusedElement(xr) is Microsoft.UI.Xaml.Controls.TextBox tb
                && Microsoft.UI.Xaml.Automation.AutomationProperties.GetAutomationId(tb) is { } tid && tid.StartsWith("task-line-title-"))
                caretTask = $"{tid["task-line-title-".Length..]}:{tb.SelectionStart}";
        }
        catch (Exception) { }
        var printouts = _source.PrintoutsOf(page.Id).Select(p => p.Set).Distinct().Count();
        var ink = _source.InkOf(page.Id).Count;
        var saved = ShownSave == SaveState.Saved && _source.PendingChanges == 0 ? 1 : 0;
        var scrollY = (int)Math.Round(_scroll?.VerticalOffset ?? 0);
        return $"title={page.Title.Replace(";", ",")};boxes={page.Boxes.Count};bullets={bullets};numbered={numbered};tables={tables};images={images};tasks={tasks};printouts={printouts};" +
               $"ink={ink};saved={saved};scrollY={scrollY};caret={caret};caretTask={caretTask};locked={(page.State == PageState.Locked ? 1 : 0)}";
    }
}

/// <summary>The hidden <c>bdd-page-state</c> element (BDD mode only, added by MainWindow): a 1×1 transparent text block that is never hit; its Name and ItemStatus
/// carry the open page's <see cref="PageView.BddState"/>, read again every 100 ms.</summary>
internal static class BddReadout
{
    public static Microsoft.UI.Xaml.Controls.TextBlock Create()
    {
        var tb = new Microsoft.UI.Xaml.Controls.TextBlock
        {
            Width = 1, Height = 1, Opacity = 0, IsHitTestVisible = false,
            HorizontalAlignment = Microsoft.UI.Xaml.HorizontalAlignment.Left, VerticalAlignment = Microsoft.UI.Xaml.VerticalAlignment.Bottom,
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(tb, "bdd-page-state");
        // On the GitHub-hosted runner (no real mouse device) the window's root scroll viewer takes the keyboard with FocusState.Pointer ~10 ms after a
        // click into a box or a task title (the release goes on to it), so the box clicked loses the caret at once (bdd.yml run 49058978318 trace:
        // "BoxTextView#box-… -> ScrollViewer# state=Pointer", the scroll viewer with no parent). Real clicks don't do this. BDD mode only: a pointer focus
        // move onto the root scroll viewer is cancelled, so the keyboard stays where the click put it.
        Microsoft.UI.Xaml.Input.FocusManager.GettingFocus += (_, e) =>
        {
            try
            {
                BoxTextView.Trace($"TEMP getting focus {e.OldFocusedElement?.GetType().Name}#{(e.OldFocusedElement is Microsoft.UI.Xaml.DependencyObject od ? Microsoft.UI.Xaml.Automation.AutomationProperties.GetAutomationId(od) : "")} -> {e.NewFocusedElement?.GetType().Name}#{(e.NewFocusedElement is Microsoft.UI.Xaml.DependencyObject nd ? Microsoft.UI.Xaml.Automation.AutomationProperties.GetAutomationId(nd) : "")} state={e.FocusState}");
                if (e.FocusState == Microsoft.UI.Xaml.FocusState.Pointer && e.NewFocusedElement is Microsoft.UI.Xaml.Controls.ScrollViewer sv
                    && Microsoft.UI.Xaml.Media.VisualTreeHelper.GetParent(sv) is null && e.OldFocusedElement is not null)
                    e.TryCancel();
            }
            catch (Exception) { }
        };
        var last = "";
        void Update()
        {
            string s;
            try { s = PageView.Current?.BddState() ?? "title=;none=1"; } catch (Exception e) { s = "error=" + e.GetType().Name; }
            if (s == last) return;
            last = s;
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(tb, s);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(tb, s);
        }
        var timer = new Microsoft.UI.Xaml.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(100) };
        timer.Tick += (_, _) => Update();
        tb.Loaded += (_, _) => timer.Start();
        tb.Unloaded += (_, _) => timer.Stop();
        Update();
        return tb;
    }
}
