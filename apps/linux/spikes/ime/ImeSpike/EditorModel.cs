using System.Globalization;

namespace ImeSpike;

/// <summary>Stand-in for the Rust <c>EditorSession</c>: one string, an anchor/head selection and the marked (preedit) text.
/// In the real app the session owns all of this and the view only renders <c>ViewRender</c>.</summary>
internal sealed class EditorModel
{
    public string Text { get; private set; } = "";
    public int Anchor { get; private set; }
    public int Head { get; private set; }
    public string? Marked { get; private set; }
    public int MarkedCursor { get; private set; }

    public int SelStart => Math.Min(Anchor, Head);
    public int SelEnd => Math.Max(Anchor, Head);
    public bool HasSelection => Anchor != Head;
    public string SelectedText => Text[SelStart..SelEnd];

    /// <summary>Replaces the selection with <paramref name="s"/> (typing, paste, IME commit).</summary>
    public void Insert(string s)
    {
        var start = SelStart;
        Text = Text[..start] + s + Text[SelEnd..];
        Anchor = Head = start + s.Length;
        Marked = null;
    }

    public void SetMarked(string? text, int cursor)
    {
        Marked = string.IsNullOrEmpty(text) ? null : text;
        MarkedCursor = Math.Clamp(cursor, 0, Marked?.Length ?? 0);
    }

    public void Backspace()
    {
        if (HasSelection) { Insert(""); return; }
        if (Head == 0) return;
        var p = PrevBoundary(Head);
        Text = Text.Remove(p, Head - p);
        Anchor = Head = p;
    }

    public void Delete()
    {
        if (HasSelection) { Insert(""); return; }
        if (Head >= Text.Length) return;
        var n = NextBoundary(Head);
        Text = Text.Remove(Head, n - Head);
    }

    public void MoveTo(int offset, bool extend)
    {
        Head = Math.Clamp(offset, 0, Text.Length);
        if (!extend) Anchor = Head;
    }

    public void SelectAll() { Anchor = 0; Head = Text.Length; }

    public void Left(bool extend, bool word)
    {
        if (!extend && HasSelection && !word) { MoveTo(SelStart, false); return; }
        MoveTo(word ? WordLeft(Head) : PrevBoundary(Head), extend);
    }

    public void Right(bool extend, bool word)
    {
        if (!extend && HasSelection && !word) { MoveTo(SelEnd, false); return; }
        MoveTo(word ? WordRight(Head) : NextBoundary(Head), extend);
    }

    public int PrevBoundary(int i)
    {
        int last = 0, at = 0;
        while (at < i && at < Text.Length)
        {
            last = at;
            at += Math.Max(1, StringInfo.GetNextTextElementLength(Text, at));
        }
        return Math.Min(last, i);
    }

    public int NextBoundary(int i) => i >= Text.Length ? Text.Length : i + Math.Max(1, StringInfo.GetNextTextElementLength(Text, i));

    private int WordLeft(int i)
    {
        while (i > 0 && char.IsWhiteSpace(Text[i - 1])) i--;
        while (i > 0 && !char.IsWhiteSpace(Text[i - 1])) i--;
        return i;
    }

    private int WordRight(int i)
    {
        while (i < Text.Length && !char.IsWhiteSpace(Text[i])) i++;
        while (i < Text.Length && char.IsWhiteSpace(Text[i])) i++;
        return i;
    }

    public object Snapshot(bool focused, bool composing) => new
    {
        text = Text,
        anchor = Anchor,
        head = Head,
        marked = Marked,
        markedCursor = MarkedCursor,
        focused,
        composing,
    };
}
