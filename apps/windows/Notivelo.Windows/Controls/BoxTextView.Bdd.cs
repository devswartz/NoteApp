using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using N = Notivelo.Native;

namespace Notivelo.Windows.Controls;

/// <summary>What the BDD readout (<c>bdd-page-state</c>, docs/testing/bdd.md section 6) reads from a box: its block lines, tables and caret, from the last render
/// the view drew (the model the renderer draws from). Read-only; nothing here changes the box.</summary>
internal sealed partial class BoxTextView
{
    /// <summary>The block lines of the last render (paragraphs, list items, task title lines, images ...), or none before the first render.</summary>
    internal IReadOnlyList<N.ViewLine> BddLines => _r?.View.Lines ?? Array.Empty<N.ViewLine>();

    /// <summary>How many tables the box has.</summary>
    internal int BddTables
    {
        get
        {
            try { return Notivelo.Windows.Text.DocInfo.Parse(SafeDoc()).Tables.Count; } catch (Exception) { return 0; }
        }
    }

    /// <summary>The caret as (line index, column) when the box has the keyboard, else null.</summary>
    internal (int Line, int Col)? BddCaret
    {
        get
        {
            if (!_focused || _r is not { } r) return null;
            var head = (int)r.View.Selection.Head;
            var lines = r.View.Lines;
            for (var i = lines.Length - 1; i >= 0; i--)
                if ((int)lines[i].Offset <= head) return (i, head - (int)lines[i].Offset);
            return null;
        }
    }

    /// <summary>BDD mode only: a task title's drawn text width (<c>textw=N</c> in its ItemStatus, device-independent pixels), so a scenario can click just at the
    /// end of the text: the label itself spans the whole title column.</summary>
    private static void BddTextWidth(TextBlock title)
    {
        try
        {
            var probe = new TextBlock { Text = title.Text, FontSize = title.FontSize, FontFamily = title.FontFamily, FontWeight = title.FontWeight, TextWrapping = TextWrapping.NoWrap };
            probe.Measure(new global::Windows.Foundation.Size(double.PositiveInfinity, double.PositiveInfinity));
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetItemStatus(title, "textw=" + Math.Round(probe.DesiredSize.Width).ToString(System.Globalization.CultureInfo.InvariantCulture));
        }
        catch (Exception) { }
    }

    /// <summary>BDD mode only: each block line's kind and band in the view (<c>;bands=paragraph@6+24,image@30+90,…</c>, device-independent pixels from the
    /// view's top), so a scenario can click a given line as a user would. Empty outside BDD mode.</summary>
    private string BddStatus
    {
        get
        {
            if (!Notivelo.Windows.Data.BddHooks.On || _r is not { } r) return "";
            var parts = new List<string>();
            for (var i = 0; i < r.View.Lines.Length; i++)
                parts.Add(LineBand(i) is { } b ? $"{r.View.Lines[i].Kind}@{b.Top:0}+{b.Height:0}" : r.View.Lines[i].Kind + "@-1+0");
            return ";bands=" + string.Join(",", parts);
        }
    }

    /// <summary>The task whose title is being edited in place and the caret in it, else null.</summary>
    internal (string TaskId, int Offset)? BddTitleCaret =>
        _titleEditId is { } id && _titleBox is { } tb && tb.FocusState != Microsoft.UI.Xaml.FocusState.Unfocused ? (id, tb.SelectionStart) : null;
}
