using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace Notivelo.Windows.Text;

// Pasting and dropping from other apps into a box (Mac audit #30, #62): when a picture wins over the text beside it, RTF as HTML, and what a text drop
// pastes. Unit tested in MediaRulesTests.

/// <summary>The XAML-free rules of pastes and drops from other apps.</summary>
internal static class PasteRules
{
    /// <summary>Whether a paste takes the clipboard's picture rather than its text: there is a picture, no RTF (Word and WordPad put a picture of the text
    /// beside it), and no HTML other than the picture itself (a browser's "Copy image" puts the image's address or an <c>&lt;img&gt;</c> beside it).</summary>
    public static bool PastePicture(bool hasBitmap, bool hasRtf, string? html) =>
        hasBitmap && !hasRtf && (string.IsNullOrWhiteSpace(html) || OnlyImage(html));

    private static bool OnlyImage(string html) =>
        html.Contains("<img", StringComparison.OrdinalIgnoreCase)
        && WebUtility.HtmlDecode(Regex.Replace(html, "<[^>]*>", "")).Replace(' ', ' ').Trim().Length == 0;

    /// <summary>What a drop of text from another app pastes: its HTML and its text, or a web address as the text; null when there is nothing, or for the
    /// app's own drag text ("notivelo:page:…").</summary>
    public static (string Html, string Text)? DroppedText(string? html, string? text, string? uri)
    {
        html ??= ""; text ??= "";
        if (html.Length == 0 && text.StartsWith("notivelo:", StringComparison.Ordinal)) return null;
        if (text.Length == 0 && !string.IsNullOrWhiteSpace(uri)) text = uri.Trim();
        return html.Length == 0 && text.Length == 0 ? null : (html, text);
    }

    // ---- RTF to HTML (best effort: paragraphs, line breaks, bold, italic, underline, strikethrough, Unicode and code page characters) ----

    private record struct Style(bool B, bool I, bool U, bool S, bool Skip, int Uc);

    /// <summary>Destinations that are not text (font and colour tables, pictures, field instructions...): skipped with their group.</summary>
    private static readonly HashSet<string> Skipped = new()
    {
        "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "headerl", "headerr", "headerf", "footerl", "footerr", "footerf",
        "listtable", "listoverridetable", "rsidtbl", "generator", "themedata", "colorschememapping", "datastore", "latentstyles", "xmlnstbl", "mmathPr",
        "pgdsctbl", "fldinst", "bkmkstart", "bkmkend", "filetbl", "revtbl", "userprops", "xe", "tc", "nonshppict", "shp",
    };

    /// <summary>Windows-1252's characters for bytes 0x80-0x9F (the rest of the code page is Latin-1).</summary>
    private const string Cp1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

    /// <summary>RTF (TextEdit, WordPad, Outlook) as simple HTML for the engine's paste: one <c>&lt;p&gt;</c> per paragraph, <c>&lt;br&gt;</c> for line breaks, and
    /// <c>&lt;strong&gt;</c>, <c>&lt;em&gt;</c>, <c>&lt;u&gt;</c>, <c>&lt;s&gt;</c>. "" when the text isn't RTF.</summary>
    public static string RtfToHtml(string? rtf)
    {
        if (string.IsNullOrEmpty(rtf) || !rtf.TrimStart().StartsWith("{\\rtf", StringComparison.Ordinal)) return "";
        var paras = new List<string>();
        var line = new StringBuilder();
        var stack = new Stack<Style>();
        var cur = new Style(false, false, false, false, false, 1);
        var open = new Style();
        var skipChars = 0;

        void Close()
        {
            if (open.S) line.Append("</s>");
            if (open.U) line.Append("</u>");
            if (open.I) line.Append("</em>");
            if (open.B) line.Append("</strong>");
            open = new Style();
        }
        void Emit(string t)
        {
            if (cur.Skip) return;
            if ((open.B, open.I, open.U, open.S) != (cur.B, cur.I, cur.U, cur.S))
            {
                Close();
                if (cur.B) line.Append("<strong>");
                if (cur.I) line.Append("<em>");
                if (cur.U) line.Append("<u>");
                if (cur.S) line.Append("<s>");
                open = cur;
            }
            line.Append(t.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;"));
        }
        void EndPara()
        {
            if (cur.Skip) return;
            Close();
            paras.Add(line.ToString());
            line.Clear();
        }
        // a character the \uN before it stands for is skipped (\ucN of them)
        bool Skip() { if (skipChars <= 0) return false; skipChars--; return true; }

        var i = 0;
        while (i < rtf.Length)
        {
            var c = rtf[i];
            if (c == '{') { stack.Push(cur); i++; continue; }
            if (c == '}') { if (stack.Count > 0) cur = stack.Pop(); skipChars = 0; i++; continue; }
            if (c is '\r' or '\n') { i++; continue; }
            if (c != '\\') { i++; if (!Skip()) Emit(c.ToString()); continue; }
            // a control symbol or a control word
            if (i + 1 >= rtf.Length) break;
            var n = rtf[i + 1];
            if (!char.IsAsciiLetter(n))
            {
                i += 2;
                switch (n)
                {
                    case '\\' or '{' or '}': if (!Skip()) Emit(n.ToString()); break;
                    case '~': if (!Skip()) Emit(" "); break;
                    case '_': if (!Skip()) Emit("‑"); break;
                    case '*': cur.Skip = true; break;
                    case '\r' or '\n': EndPara(); break;
                    case '\'':
                        if (i + 2 <= rtf.Length && int.TryParse(rtf.AsSpan(i, 2), System.Globalization.NumberStyles.HexNumber, null, out var b))
                        {
                            i += 2;
                            if (!Skip()) Emit((b >= 0x80 && b <= 0x9f ? Cp1252[b - 0x80] : (char)b).ToString());
                        }
                        break;
                }
                continue;
            }
            var s = i + 1;
            var e = s;
            while (e < rtf.Length && char.IsAsciiLetter(rtf[e])) e++;
            var word = rtf[s..e];
            var ps = e;
            if (e < rtf.Length && (rtf[e] == '-' || char.IsAsciiDigit(rtf[e]))) { e++; while (e < rtf.Length && char.IsAsciiDigit(rtf[e])) e++; }
            int? param = e > ps && int.TryParse(rtf.AsSpan(ps, e - ps), out var pv) ? pv : null;
            if (e < rtf.Length && rtf[e] == ' ') e++;   // the space ending a control word is part of it
            i = e;
            var on = param is null || param != 0;
            switch (word)
            {
                case "b": cur.B = on; break;
                case "i": cur.I = on; break;
                case "ul": cur.U = on; break;
                case "ulnone": cur.U = false; break;
                case "strike": cur.S = on; break;
                case "plain": cur.B = cur.I = cur.U = cur.S = false; break;
                case "par": EndPara(); break;
                case "line": if (!cur.Skip) { Close(); line.Append("<br>"); } break;
                case "tab": Emit("\t"); break;
                case "emdash": Emit("—"); break;
                case "endash": Emit("–"); break;
                case "bullet": Emit("•"); break;
                case "lquote": Emit("‘"); break;
                case "rquote": Emit("’"); break;
                case "ldblquote": Emit("“"); break;
                case "rdblquote": Emit("”"); break;
                case "uc": cur.Uc = Math.Max(0, param ?? 1); break;
                case "u":
                    if (param is { } u) { Emit(((char)(u < 0 ? u + 65536 : u)).ToString()); skipChars = cur.Uc; }
                    break;
                default:
                    if (Skipped.Contains(word)) cur.Skip = true;
                    break;
            }
        }
        if (line.Length > 0) { Close(); paras.Add(line.ToString()); }
        while (paras.Count > 0 && paras[^1].Length == 0) paras.RemoveAt(paras.Count - 1);
        return paras.Count == 0 ? "" : string.Concat(paras.Select(p => "<p>" + p + "</p>"));
    }
}
