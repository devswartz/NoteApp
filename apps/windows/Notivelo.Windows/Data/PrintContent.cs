using N = Notivelo.Native;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Data;

/// <summary>A box's content from the core (typed <c>ContentNode</c>s) as print blocks, the way the web's printDoc.ts draws a box: lists with their markers, task
/// references as checklist lines with the notes under them, tables and callouts whole, toggles open, headings, code, images and file cards.</summary>
internal sealed class PrintContent
{
    private readonly Func<string, PTask?> _task;
    private readonly Func<string, string?> _pageTitle;

    public PrintContent(Func<string, PTask?> task, Func<string, string?> pageTitle) { _task = task; _pageTitle = pageTitle; }

    public List<PBlock> Blocks(IEnumerable<N.ContentNode> nodes, int depth = 0)
    {
        var o = new List<PBlock>();
        foreach (var n in nodes) Walk(n, o, depth);
        return o;
    }

    private void Walk(N.ContentNode node, List<PBlock> o, int depth)
    {
        switch (node.Kind)
        {
            case N.NodeKind.Paragraph:
                o.Add(new PText(PKind.Paragraph, Spans(node.Children)) { Indent = depth });
                break;
            case N.NodeKind.Heading:
                var level = (int)Math.Clamp(Number(node, "level") ?? 1, 1, 3);
                o.Add(new PText(level == 1 ? PKind.H1 : level == 2 ? PKind.H2 : PKind.H3, Spans(node.Children)) { Indent = depth });
                break;
            case N.NodeKind.CodeBlock:
                o.Add(new PCode(PlainText(node)) { Indent = depth });
                break;
            case N.NodeKind.HorizontalRule:
                o.Add(new PRule { Indent = depth });
                break;
            case N.NodeKind.BulletList or N.NodeKind.OrderedList:
                var ordered = node.Kind is N.NodeKind.OrderedList;
                for (var i = 0; i < node.Children.Length; i++)
                {
                    var marker = ordered ? (i < node.Markers.Length ? node.Markers[i] : $"{i + 1}.") : depth % 2 == 0 ? "•" : "◦";
                    Item(node.Children[i], o, depth, marker, null);
                }
                break;
            case N.NodeKind.TaskList:
                foreach (var it in node.Children) Item(it, o, depth, null, Bool(it, "checked") ?? false);
                break;
            case N.NodeKind.TaskRef:
                var t = _task(Text(node, "taskId") ?? "");
                o.Add((t ?? new PTask("", false, "", true)) with { Indent = depth });
                foreach (var c in node.Children) Walk(c, o, depth + 1);
                break;
            case N.NodeKind.Blockquote:
                o.Add(new PQuote(Blocks(node.Children)) { Indent = depth });
                break;
            case N.NodeKind.Callout:
                o.Add(new PCallout(Text(node, "emoji") is { Length: > 0 } e ? e : "\U0001F4A1", Blocks(node.Children)) { Indent = depth });
                break;
            case N.NodeKind.DetailsSummary:
                o.Add(new PText(PKind.Paragraph, Spans(node.Children)) { Indent = depth, Summary = true });
                break;
            case N.NodeKind.DetailsContent:
                foreach (var c in node.Children) Walk(c, o, depth + 1);
                break;
            case N.NodeKind.Table:
                o.Add(new PTable(node.Children.Where(r => r.Kind is N.NodeKind.TableRow).Select(r => (IReadOnlyList<PCell>)r.Children.Select(c =>
                    new PCell(Blocks(c.Children), c.Kind is N.NodeKind.TableHeader, (int)Math.Max(1, Number(c, "colspan") ?? 1), (int)Math.Max(1, Number(c, "rowspan") ?? 1))).ToList()).ToList()) { Indent = depth });
                break;
            case N.NodeKind.Image:
                o.Add(new PImage(Text(node, "src") ?? "", Text(node, "alt"), Number(node, "width") ?? 0, Number(node, "height") ?? 0) { Indent = depth });
                break;
            case N.NodeKind.FileAttachment:
                o.Add(new PFile(Text(node, "name") ?? "File") { Indent = depth });
                break;
            case N.NodeKind.Text or N.NodeKind.Mention or N.NodeKind.PageLink or N.NodeKind.HardBreak:
                o.Add(new PText(PKind.Paragraph, Spans(new[] { node })) { Indent = depth });
                break;
            default: // details, list items, unknown: their children in order
                foreach (var c in node.Children) Walk(c, o, depth);
                break;
        }
    }

    /// <summary>A list or task item: its first paragraph carries the marker (or the checklist box), later blocks and nested lists follow one level in.</summary>
    private void Item(N.ContentNode item, List<PBlock> o, int depth, string? marker, bool? check)
    {
        var first = true;
        foreach (var c in item.Children)
        {
            if (first && c.Kind is N.NodeKind.Paragraph)
                o.Add(new PText(PKind.Paragraph, Spans(c.Children)) { Indent = depth, Marker = marker, Check = check });
            else
            {
                if (first) o.Add(new PText(PKind.Paragraph, Array.Empty<PSpan>()) { Indent = depth, Marker = marker, Check = check });
                Walk(c, o, depth + 1);
            }
            first = false;
        }
        if (first) o.Add(new PText(PKind.Paragraph, Array.Empty<PSpan>()) { Indent = depth, Marker = marker, Check = check });
    }

    private List<PSpan> Spans(IEnumerable<N.ContentNode> nodes)
    {
        var o = new List<PSpan>();
        foreach (var n in nodes)
        {
            switch (n.Kind)
            {
                case N.NodeKind.Text:
                    foreach (var r in n.Runs) o.Add(Span(r));
                    break;
                case N.NodeKind.HardBreak:
                    o.Add(new PSpan("\n"));
                    break;
                case N.NodeKind.Mention:
                    o.Add(new PSpan("@" + (Text(n, "label") ?? ""), Bold: true));
                    break;
                case N.NodeKind.PageLink:
                    o.Add(new PSpan(_pageTitle(Text(n, "pageId") ?? "") ?? "Page", Bold: true));
                    break;
                default:
                    o.AddRange(Spans(n.Children));
                    break;
            }
        }
        return o;
    }

    private static PSpan Span(N.TextRun run)
    {
        var s = new PSpan(run.Text);
        foreach (var m in run.Marks)
        {
            s = m switch
            {
                N.Mark.Bold => s with { Bold = true },
                N.Mark.Italic => s with { Italic = true },
                N.Mark.Underline => s with { Underline = true },
                N.Mark.Strike => s with { Strike = true },
                N.Mark.Code => s with { Code = true },
                N.Mark.Link l => s with { Href = l.Href, Underline = true },
                N.Mark.TextColor c => s with { Color = c.Color },
                N.Mark.Highlight h => s with { Highlight = h.Color ?? "yellow" },
                _ => s,
            };
        }
        return s;
    }

    private static string PlainText(N.ContentNode n)
    {
        var sb = new System.Text.StringBuilder();
        void Go(N.ContentNode x)
        {
            foreach (var r in x.Runs) sb.Append(r.Text);
            if (x.Kind is N.NodeKind.HardBreak) sb.Append('\n');
            foreach (var c in x.Children) Go(c);
        }
        Go(n);
        return sb.ToString();
    }

    private static string? Text(N.ContentNode n, string name) => n.Attrs.FirstOrDefault(a => a.Name == name)?.Value switch
    {
        N.AttrValue.Text t => t.Value,
        N.AttrValue.Number x => x.Value.ToString(System.Globalization.CultureInfo.InvariantCulture),
        _ => null,
    };

    private static double? Number(N.ContentNode n, string name) => n.Attrs.FirstOrDefault(a => a.Name == name)?.Value switch
    {
        N.AttrValue.Number x => x.Value,
        N.AttrValue.Text t when double.TryParse(t.Value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var d) => d,
        _ => null,
    };

    private static bool? Bool(N.ContentNode n, string name) => n.Attrs.FirstOrDefault(a => a.Name == name)?.Value switch
    {
        N.AttrValue.Bool b => b.Value,
        _ => null,
    };
}
