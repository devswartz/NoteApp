using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Geometry;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Text;
using Windows.Foundation;
using N = Notivelo.Native;

namespace Notivelo.Windows.Controls;

/// <summary>left22: spellcheck (PARITY 125) like a browser's contenteditable: a red zig-zag under misspelled words of an editable box, and suggestions, Ignore and
/// Add to dictionary at the top of the right-click menu. The words and the rules are in <see cref="SpellRules"/>, the engine in <see cref="SpellChecker"/>.</summary>
internal sealed partial class BoxTextView
{
    /// <summary>A misspelled word: the index into <c>_boxes</c>, and the word's start and length within the line.</summary>
    private readonly record struct SpellMark(int Box, int Start, int Len);

    /// <summary>The words to mark. Not in read-only boxes, code blocks, links, inline code, atoms, nor while composing; with <paramref name="applyCaret"/> the word holding the caret is left out.</summary>
    private List<SpellMark> SpellMarks(bool applyCaret)
    {
        // every draw (the caret blinks) and every readout asks: the answer only changes with a new render, focus, a composition or a dictionary change
        var key = (applyCaret, _focused, _composing, SpellChecker.Version);
        if (_spellCache is { } c && ReferenceEquals(c.R, _r) && c.Key == key) return c.Marks;
        var marks = SpellMarksNow(applyCaret);
        _spellCache = (_r, key, marks);
        return marks;
    }

    private (N.ViewRender? R, (bool, bool, bool, int) Key, List<SpellMark> Marks)? _spellCache;

    private List<SpellMark> SpellMarksNow(bool applyCaret)
    {
        var res = new List<SpellMark>();
        var r = _r;
        if (r is null || !Interactive || _composing || r.View.Marked is not null || !SpellChecker.Available) return res;
        var sel = r.View.Selection;
        var caret = applyCaret && _focused && sel.Anchor == sel.Head ? (int)sel.Head : -1;
        for (var i = 0; i < _boxes.Count; i++)
        {
            var b = _boxes[i];
            var line = b.Line;
            if (b.Hidden || b.Text is null || !line.IsText || line.Kind == "codeBlock" || line.Len == 0) continue;
            var skip = RunMap.Resolve(line).Where(s => s.Style.Code || s.Style.Href is not null).Select(s => (s.Start, s.End)).ToList();
            foreach (var a in line.Atoms) skip.Add(((int)a.Offset, (int)a.Offset + 1));
            var text = RunMap.TextOf(r.View.Text, line);
            foreach (var w in SpellRules.Words(text, skip))
            {
                if (caret >= 0 && SpellRules.CaretInside(w.Start + (int)line.Offset, w.Len, caret)) continue;
                if (SpellChecker.IsMisspelled(text.Substring(w.Start, w.Len))) res.Add(new SpellMark(i, w.Start, w.Len));
            }
        }
        return res;
    }

    /// <summary>The test readout: the number of marked words, or "off" when there is no checker.</summary>
    private string SpellReadout()
    {
        try { return SpellChecker.Available ? SpellMarks(true).Count.ToString() : "off"; } catch (Exception) { return "off"; }
    }

    private void DrawSpell(CanvasDrawingSession ds)
    {
        try
        {
            var marks = SpellMarks(true);
            if (marks.Count == 0) return;
            var red = Hex("#E81123");
            foreach (var m in marks)
            {
                var b = _boxes[m.Box];
                foreach (var reg in b.Text!.GetCharacterRegions(m.Start, m.Len))
                {
                    var x0 = (float)(b.X + reg.LayoutBounds.X);
                    var x1 = x0 + (float)reg.LayoutBounds.Width;
                    var y = (float)(b.Y + reg.LayoutBounds.Bottom) - 1.5f;
                    if (x1 - x0 < 1) continue;
                    using var pb = new CanvasPathBuilder(ds);
                    pb.BeginFigure(x0, y);
                    var up = true;
                    for (var x = x0 + 2; ; x += 2)
                    {
                        pb.AddLine(Math.Min(x, x1), up ? y - 1.5f : y);
                        up = !up;
                        if (x >= x1) break;
                    }
                    pb.EndFigure(CanvasFigureLoop.Open);
                    using var g = CanvasGeometry.CreatePath(pb);
                    ds.DrawGeometry(g, red, 1f);
                }
            }
        }
        catch (Exception e) { Log("spell draw", e); }
    }

    /// <summary>On a right-click in a misspelled word: its suggestions (replacing the word), Ignore and Add to dictionary, then a separator, at the top of the menu.</summary>
    private void AddSpellItems(MenuFlyout f, Point at)
    {
        try
        {
            if (_r is not { } r) return;
            var off = HitOffset(at);
            var marks = SpellMarks(false);
            var k = marks.FindIndex(m => off >= _boxes[m.Box].Line.Offset + m.Start && off <= _boxes[m.Box].Line.Offset + m.Start + m.Len);
            if (k < 0) return;
            var mk = marks[k];
            var line = _boxes[mk.Box].Line;
            var from = (int)line.Offset + mk.Start;
            var to = from + mk.Len;
            var word = RunMap.TextOf(r.View.Text, line).Substring(mk.Start, mk.Len);
            foreach (var e in SpellRules.Entries(word, SpellChecker.Suggest(word).Select(s => SpellRules.MatchCase(word, s))))
            {
                var it = new MenuFlyoutItem { Text = e.Text };
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(it, e.Id);
                var kind = e.Kind; var text = e.Text;
                if (kind == "suggest") it.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
                it.Click += (_, _) =>
                {
                    try
                    {
                        if (kind == "suggest") _session.ReplaceViewRange((uint)from, (uint)to, text);
                        else if (kind == "ignore") SpellChecker.Ignore(word);
                        else SpellChecker.Add(word);
                        Render();
                        _canvas.Invalidate();
                    }
                    catch (Exception ex) { Log("spell menu", ex); }
                    Focus(Microsoft.UI.Xaml.FocusState.Programmatic);
                };
                f.Items.Add(it);
            }
            f.Items.Add(new MenuFlyoutSeparator());
        }
        catch (Exception e) { Log("spell menu", e); }
    }
}
