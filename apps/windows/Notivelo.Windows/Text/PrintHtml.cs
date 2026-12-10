using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace Notivelo.Windows.Text;

/// <summary>The HTML the editor puts on the clipboard for a selection (nv-editor <c>clipboard.rs html_of</c>: p, h1-h3, pre, ul/ol/li, blockquote, hr, img, file cards, task
/// references, strong/em/u/s/code/a) as print blocks: what "Print selection" prints for selected text, cut where the selection starts and ends, formatting kept.
/// The clipboard's HTML says neither where a numbered list starts nor which checklist items are ticked, so a numbered cut counts from 1 and checklist boxes print empty.</summary>
public static class PrintHtml
{
    private static readonly Regex Tag = new(@"<(/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*?)?)\s*(/?)>", RegexOptions.Compiled);
    private static readonly Regex Attr = new(@"([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:""([^""]*)""|'([^']*)'|([^\s""'>]+)))?", RegexOptions.Compiled);

    private sealed class ListState { public bool Ordered; public bool Task; public int Count; }

    /// <summary>The blocks of a clip's HTML. <paramref name="task"/> turns a task reference's id into its line; <paramref name="pageTitle"/> names a page link.</summary>
    public static List<PBlock> Parse(string html, Func<string, PBlock>? task = null, Func<string, string?>? pageTitle = null)
    {
        var stack = new Stack<List<PBlock>>();
        stack.Push(new List<PBlock>());
        var lists = new Stack<ListState>();
        var divs = new Stack<string>(); // "task", "skip" or "" per open div
        var spans = new List<PSpan>();
        string? block = null; // p, h1..h3, pre while open
        string? pending = null; bool? pendingCheck = null; var haveItem = false;
        int bold = 0, italic = 0, under = 0, strike = 0, code = 0, skip = 0;
        var hrefs = new Stack<string?>();
        var taskDepth = 0;

        int Indent() => Math.Max(0, lists.Count - 1) + taskDepth;

        void Flush()
        {
            if (block is null) return;
            var kind = block switch { "h1" => PKind.H1, "h2" => PKind.H2, "h3" => PKind.H3, _ => PKind.Paragraph };
            if (block == "pre")
                stack.Peek().Add(new PCode(string.Concat(spans.Select(s => s.Text))) { Indent = taskDepth });
            else
            {
                var item = haveItem && lists.Count > 0;
                stack.Peek().Add(new PText(kind, spans.ToList())
                {
                    Indent = item ? lists.Count - 1 + taskDepth : lists.Count + taskDepth,
                    Marker = item ? pending : null,
                    Check = item ? pendingCheck : null,
                });
                if (item) { haveItem = false; pending = null; pendingCheck = null; }
            }
            spans.Clear();
            block = null;
        }

        void Text(string raw)
        {
            if (skip > 0 || raw.Length == 0) return;
            var t = WebUtility.HtmlDecode(raw);
            if (block is null)
            {
                // text outside a block (a cut of a single line may come without its <p>): its own paragraph
                if (t.Trim().Length == 0) return;
                block = "p";
            }
            spans.Add(new PSpan(t, bold > 0, italic > 0, under > 0 || hrefs.Count > 0 && hrefs.Peek() is not null, strike > 0, code > 0 && block != "pre", hrefs.Count > 0 ? hrefs.Peek() : null));
        }

        var pos = 0;
        foreach (Match m in Tag.Matches(html))
        {
            Text(html[pos..m.Index]);
            pos = m.Index + m.Length;
            var closing = m.Groups[1].Value == "/";
            var name = m.Groups[2].Value.ToLowerInvariant();
            var attrs = Attrs(m.Groups[3].Value);
            switch (name)
            {
                case "p" or "h1" or "h2" or "h3" or "pre":
                    if (closing) Flush(); else { Flush(); block = name; }
                    break;
                case "br": if (!closing && skip == 0) { if (block is null) block = "p"; spans.Add(new PSpan("\n")); } break;
                case "strong" or "b": bold += closing ? -1 : 1; break;
                case "em" or "i": italic += closing ? -1 : 1; break;
                case "u": under += closing ? -1 : 1; break;
                case "s" or "del" or "strike": strike += closing ? -1 : 1; break;
                case "code": code += closing ? -1 : 1; break;
                case "a":
                    if (closing) { if (hrefs.Count > 0) hrefs.Pop(); }
                    else
                    {
                        hrefs.Push(attrs.TryGetValue("data-type", out var dt) && dt == "page-link" ? null : attrs.GetValueOrDefault("href"));
                        if (attrs.TryGetValue("data-page-id", out var pid) && pageTitle?.Invoke(pid) is { Length: > 0 } pt) { if (block is null) block = "p"; spans.Add(new PSpan(pt)); }
                    }
                    break;
                case "ul" or "ol":
                    Flush();
                    if (closing) { if (lists.Count > 0) lists.Pop(); }
                    else lists.Push(new ListState { Ordered = name == "ol", Task = attrs.GetValueOrDefault("data-type") == "taskList" });
                    break;
                case "li":
                    Flush();
                    if (closing) { haveItem = false; break; }
                    if (lists.Count == 0) break;
                    var l = lists.Peek(); l.Count++;
                    haveItem = true;
                    pendingCheck = l.Task ? false : null;
                    pending = l.Task ? null : l.Ordered ? l.Count + "." : (lists.Count - 1) % 2 == 0 ? "•" : "◦";
                    break;
                case "blockquote":
                    Flush();
                    if (closing) { if (stack.Count > 1) { var inner = stack.Pop(); stack.Peek().Add(new PQuote(inner) { Indent = taskDepth }); } }
                    else stack.Push(new List<PBlock>());
                    break;
                case "hr": if (!closing) { Flush(); stack.Peek().Add(new PRule { Indent = taskDepth }); } break;
                case "img":
                    if (!closing) { Flush(); stack.Peek().Add(new PImage(attrs.GetValueOrDefault("src") ?? "", attrs.GetValueOrDefault("alt"), 0, 0) { Indent = taskDepth }); }
                    break;
                case "div":
                    if (closing)
                    {
                        var kind = divs.Count > 0 ? divs.Pop() : "";
                        if (kind == "task") { Flush(); taskDepth = Math.Max(0, taskDepth - 1); }
                        else if (kind == "skip") skip--;
                        break;
                    }
                    Flush();
                    if (attrs.TryGetValue("data-task-id", out var tid))
                    {
                        stack.Peek().Add(task?.Invoke(tid) ?? new PTask("", false, "", true) { Indent = taskDepth });
                        taskDepth++;
                        divs.Push("task");
                    }
                    else if (attrs.GetValueOrDefault("data-type") == "file")
                    {
                        stack.Peek().Add(new PFile(attrs.GetValueOrDefault("data-name") ?? "file") { Indent = taskDepth });
                        skip++;
                        divs.Push("skip");
                    }
                    else divs.Push("");
                    break;
            }
        }
        Text(html[pos..]);
        Flush();
        while (stack.Count > 1) { var inner = stack.Pop(); stack.Peek().Add(new PQuote(inner)); }
        // a task's wrapper is closed by now; nothing else is left open
        return stack.Peek().Where(b => b is not PText { Plain.Length: 0, Marker: null, Check: null }).ToList();
    }

    private static Dictionary<string, string> Attrs(string raw)
    {
        var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (Match a in Attr.Matches(raw))
            d[a.Groups[1].Value] = WebUtility.HtmlDecode(a.Groups[2].Success ? a.Groups[2].Value : a.Groups[3].Success ? a.Groups[3].Value : a.Groups[4].Success ? a.Groups[4].Value : "");
        return d;
    }

    /// <summary>The plain words of blocks (what a selection says), one line per block.</summary>
    public static string PlainText(IEnumerable<PBlock> blocks)
    {
        var sb = new StringBuilder();
        void Go(IEnumerable<PBlock> bs)
        {
            foreach (var b in bs)
                switch (b)
                {
                    case PText t: sb.AppendLine(t.Plain); break;
                    case PTask k: sb.AppendLine(k.Title); break;
                    case PCode c: sb.AppendLine(c.Text); break;
                    case PQuote q: Go(q.Blocks); break;
                    case PCallout co: Go(co.Blocks); break;
                    case PFile f: sb.AppendLine(f.Name); break;
                }
        }
        Go(blocks);
        return sb.ToString().TrimEnd();
    }
}
