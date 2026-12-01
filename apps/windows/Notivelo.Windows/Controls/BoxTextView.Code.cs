using Microsoft.UI.Dispatching;
using Windows.Foundation;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Controls;

// The code block's Copy button (the web's `.code-copy`): the "Copy" at the right of the block's header puts the block's text on the clipboard and says "Copied" for a moment.
internal sealed partial class BoxTextView
{
    private int _copiedLine = -1;
    private DispatcherQueueTimer? _copiedTimer;
    private int _copyCount;

    /// <summary>The code block whose header Copy button is under the point, or null.</summary>
    private Deco? CodeCopyAt(Point p)
    {
        foreach (var d in _decos)
            if (d.Kind == DecoKind.CodeBlock && d.Line >= 0 && CodeCopyRect(d).Contains(p)) return d;
        return null;
    }

    private static Rect CodeCopyRect(Deco d) => new(d.Rect.Right - 14 - 60, d.Rect.Y, 60 + 14, Math.Min(26, d.Rect.Height));

    /// <summary>Copy the code block's text; the button reads "Copied" for 1.2 s.</summary>
    private void CopyCode(Deco d)
    {
        if (_r is not { } r) return;
        var lines = r.View.Lines.Select(l => (l.Pos, l.Kind, l.Offset, l.Len)).ToList();
        var text = CodeCopyRules.CodeBlockText(lines, r.View.Text, d.Line);
        if (text.Length == 0) return;
        WriteClipboard(text, "", false);
        _copyCount++;
        _copiedLine = d.Line;
        Render();
        _copiedTimer ??= DispatcherQueue.CreateTimer();
        _copiedTimer.Stop();
        _copiedTimer.Interval = TimeSpan.FromMilliseconds(1200);
        _copiedTimer.IsRepeating = false;
        _copiedTimer.Tick -= OnCopiedDone;
        _copiedTimer.Tick += OnCopiedDone;
        _copiedTimer.Start();
    }

    private void OnCopiedDone(DispatcherQueueTimer t, object o)
    {
        _copiedLine = -1;
        if (_r is null || !IsLoaded) return;
        Render();
    }
}

// The code block's language select (the web's `.code-lang`, left16): the label at the left of the block's header opens a menu of the core's languages; a pick runs `setCodeLanguage`
// for the block (the caret goes into it first, since the command acts on the selection).
internal sealed partial class BoxTextView
{
    private static IReadOnlyList<(string Id, string Label)>? _codeLanguages;

    /// <summary>The core's language choices (cached; the list is fixed).</summary>
    private IReadOnlyList<(string Id, string Label)> CodeLanguages()
    {
        if (_codeLanguages is { } c) return c;
        try { _codeLanguages = _session.CodeLanguages().Select(l => (l.Id, l.Label)).ToList(); }
        catch (Exception e) { Log("code languages", e); return Array.Empty<(string, string)>(); }
        return _codeLanguages;
    }

    private string CodeLanguageLabel(string? id) => CodeLanguageRules.Label(id, CodeLanguages());

    private static Rect CodeLanguageRect(Deco d) => new(d.Rect.X, d.Rect.Y, 170, Math.Min(26, d.Rect.Height));

    /// <summary>The code block whose language select is under the point (a block you can edit), or null.</summary>
    private Deco? CodeLanguageAt(Point p)
    {
        if (!Interactive) return null;
        foreach (var d in _decos)
            if (d.Kind == DecoKind.CodeBlock && d.Line >= 0 && CodeLanguageRect(d).Contains(p)) return d;
        return null;
    }

    private void ShowCodeLanguageMenu(Deco d)
    {
        if (_r is not { } r || d.Line >= r.View.Lines.Length) return;
        var offset = r.View.Lines[d.Line].Offset;
        var f = new Microsoft.UI.Xaml.Controls.MenuFlyout();
        foreach (var (id, label) in CodeLanguageRules.Menu(CodeLanguages(), d.Text))
        {
            var it = new Microsoft.UI.Xaml.Controls.ToggleMenuFlyoutItem { Text = label, IsChecked = id == (d.Text ?? "") };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(it, "code-lang-" + (id.Length == 0 ? "auto" : id));
            var pick = id;
            it.Click += (_, _) =>
            {
                try { _session.SetViewSelection(offset, offset); } catch (Exception e) { Log("code language caret", e); }
                RunCommand("setCodeLanguage", CodeLanguageRules.Args(pick));
                Focus(Microsoft.UI.Xaml.FocusState.Programmatic);
            };
            f.Items.Add(it);
        }
        var rect = CodeLanguageRect(d);
        f.ShowAt(_root, new Microsoft.UI.Xaml.Controls.Primitives.FlyoutShowOptions { Position = new Point(rect.X + 8, rect.Bottom) });
    }

    /// <summary>For the UI tests: where the first code block's language label sits in this view's own coordinates ("x,y"), or "-".</summary>
    private string CodeLanguagePoint()
    {
        foreach (var d in _decos)
            if (d.Kind == DecoKind.CodeBlock && d.Line >= 0)
            {
                var r = CodeLanguageRect(d);
                return $"{(int)(r.X + 30)},{(int)(r.Y + r.Height / 2)}";
            }
        return "-";
    }

    /// <summary>The language of the code block at the caret for the UI tests ("-" outside a code block, "auto" for none).</summary>
    private string CodeLanguageReadout()
    {
        try
        {
            if (!(_focused || ReferenceEquals(Target, this))) return "-";
            var l = _session.CodeLanguage();
            return l is null ? "-" : l.Length == 0 ? "auto" : l;
        }
        catch (Exception) { return "-"; }
    }
}

// The rule-line grid readout (left16): for the UI tests, whether every line of text sits on a whole 28 pt unit on a ruled page.
internal sealed partial class BoxTextView
{
    /// <summary>"grid=off" on a page without rule lines; else "grid=ok" when every visible line outside tables starts on a whole unit, or "grid=bad:n" with the first line that does not.</summary>
    private string GridReadout()
    {
        if (!Ruled) return "grid=off";
        for (var i = 0; i < _boxes.Count; i++)
        {
            var b = _boxes[i];
            if (b.Hidden || b.Text is null || Metrics.InTable(b.Line)) continue;
            if (!PageSettingsRules.OnGrid(b.Y)) return "grid=bad:" + i;
        }
        return "grid=ok";
    }
}
