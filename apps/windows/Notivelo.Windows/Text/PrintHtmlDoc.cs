using System.Globalization;
using System.Net;
using System.Text;

namespace Notivelo.Windows.Text;

/// <summary>A print job as one HTML document (PARITY 126 / 127, left17): what WebView2's <c>PrintToPdf</c> turns into a real text PDF (selectable, searchable text laid out like the
/// page). It follows the same layout as <c>PrintRender</c>'s sheets: the title block with a rule under it, boxes in rows (side by side when the canvas had them beside each other),
/// 11 pt body at 1.5, headings 1.75 / 1.35 / 1.12 em, tasks as checklist lines, tables at 10 pt, a new sheet for every document. Pure text, so the tests read it.</summary>
public static class PrintHtmlDoc
{
    /// <summary>The job's HTML. <paramref name="imageUri"/> gives a picture's src as a data URI (null: a grey placeholder, as the sheets draw one).</summary>
    public static string Build(PrintJob job, Func<string, string?>? imageUri = null)
    {
        var sb = new StringBuilder();
        sb.Append("<!doctype html><html><head><meta charset=\"utf-8\"><title>").Append(Esc(job.Name)).Append("</title><style>").Append(Css).Append("</style></head><body>");
        var first = true;
        foreach (var d in job.Docs)
        {
            sb.Append(first ? "<section class=\"doc\">" : "<section class=\"doc next\">");
            first = false;
            switch (d)
            {
                case PrintPageDoc p: Page(sb, p, imageUri); break;
                case PrintContentsDoc c: Contents(sb, c); break;
            }
            sb.Append("</section>");
        }
        sb.Append("</body></html>");
        return sb.ToString();
    }

    /// <summary>True when the job holds handwriting: a PDF made from HTML can't draw it, so those jobs stay pictures.</summary>
    public static bool NeedsPictures(PrintJob job) => job.Docs.OfType<PrintPageDoc>().Any(p => p.Ink is { Count: > 0 });

    private const string Css = @"
@page { margin: 0 }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: 'Segoe UI', system-ui, sans-serif; font-size: 11pt; line-height: 1.5; color: #111; }
.doc.next { break-before: page; }
.head { border-bottom: 0.8px solid #d4d4d8; padding-bottom: 8.5px; margin-bottom: 22.7px; }
.head h1 { margin: 0; font-size: 20pt; line-height: 1.2; font-weight: 700; }
.head .sub { margin-top: 5.7px; font-size: 8.5pt; line-height: 1.5; color: #666; }
.row { display: flex; gap: 24px; margin-top: 15.1px; align-items: flex-start; }
.doc > .row:first-child { margin-top: 0; }
.col { min-width: 0; }
p { margin: 0 0 0.3em; white-space: pre-wrap; overflow-wrap: anywhere; }
h1, h2, h3 { margin: 0.3em 0 0.25em; font-weight: 700; break-after: avoid; overflow-wrap: anywhere; }
h1.b { font-size: 1.75em; line-height: 1.3; } h2.b { font-size: 1.35em; line-height: 1.3; } h3.b { font-size: 1.12em; line-height: 1.35; }
.item { display: flex; margin: 0 0 0.15em; }
.item .mk { flex: none; width: 1.7em; text-align: right; padding-right: 0.45em; color: #555; }
.item .tx { flex: 1; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.sum { font-weight: 700; }
.task { display: flex; margin: 0 0 0.15em; }
.task .mk { flex: none; width: 1.7em; text-align: right; padding-right: 0.45em; color: #555; }
.task .meta { font-size: 10pt; color: #666; margin-left: 0.6em; }
.task.done .tt { color: #666; text-decoration: line-through; }
.task.miss .tt { color: #666; font-style: italic; }
pre { margin: 0.6em 0; padding: 0.5em 0.7em; background: #f6f6f7; border: 0.8px solid #d4d4d8; border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; font-family: 'Cascadia Mono', Consolas, monospace; font-size: 10pt; line-height: 1.4; }
code { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 0.92em; background: #f1f1f3; border-radius: 3px; padding: 0 0.2em; }
hr { border: 0; border-top: 0.8px solid #d4d4d8; margin: 0.9em 0; }
blockquote { margin: 0.6em 0; padding-left: 19px; border-left: 3px solid #d4d4d8; }
.callout { display: flex; gap: 0.7em; margin: 0.6em 0; padding: 9.4px 11.3px; border: 0.8px solid #d4d4d8; border-radius: 7.5px; break-inside: avoid; }
.callout .em { flex: none; }
.callout .in { flex: 1; min-width: 0; }
table { border-collapse: collapse; width: 100%; margin: 0.6em 0; font-size: 10pt; line-height: 1.35; table-layout: fixed; }
td, th { border: 0.8px solid #c8c8cd; padding: 3.4px 5.3px; vertical-align: top; text-align: left; overflow-wrap: anywhere; }
th { background: #f3f3f5; font-weight: 700; }
tr { break-inside: avoid; }
td p, th p { margin: 0; }
img { max-width: 100%; height: auto; display: block; margin: 0.4em 0; }
.ph { background: #ececef; border: 0.8px solid #d4d4d8; margin: 0.4em 0; color: #666; font-size: 9pt; display: flex; align-items: center; justify-content: center; }
.file { margin: 0.4em 0; padding: 0.35em 0.7em; border: 0.8px solid #d4d4d8; border-radius: 6px; display: inline-block; }
.muted { color: #666; }
.cn { margin: 0.15em 0; }
.cn.sec { font-weight: 700; font-size: 11.5pt; margin-top: 0.5em; }
a { color: #1d4ed8; text-decoration: underline; }
";

    private static string Esc(string? s) => WebUtility.HtmlEncode(s ?? "");

    // ---- documents ----

    private static void Head(StringBuilder sb, string title, string? icon, string? sub)
    {
        sb.Append("<div class=\"head\"><h1>").Append(Esc((icon is { Length: > 0 } ? icon + " " : "") + (title.Length == 0 ? "Untitled" : title))).Append("</h1>");
        if (!string.IsNullOrEmpty(sub)) sb.Append("<div class=\"sub\">").Append(Esc(sub)).Append("</div>");
        sb.Append("</div>");
    }

    private static void Page(StringBuilder sb, PrintPageDoc p, Func<string, string?>? img)
    {
        if (!p.Selection || p.Title.Length > 0) Head(sb, p.Title, p.Icon, p.Selection ? null : p.Sub);
        var geoms = p.Boxes.Select(b => new PGeom(b.Id, b.X, b.Y, b.W, b.Wide, b.H > 0 ? b.H : PrintFlow.EstimateHeight(b.Blocks))).ToList();
        var byId = p.Boxes.ToDictionary(b => b.Id);
        foreach (var row in PrintFlow.Rows(geoms))
        {
            sb.Append("<div class=\"row\">");
            for (var i = 0; i < row.Ids.Count; i++)
            {
                sb.Append("<div class=\"col\" style=\"flex:").Append(row.Widths[i].ToString("0.####", CultureInfo.InvariantCulture)).Append(" 1 0\">");
                Blocks(sb, byId[row.Ids[i]].Blocks, img);
                sb.Append("</div>");
            }
            sb.Append("</div>");
        }
        if (p.Boxes.Count == 0) sb.Append("<p class=\"muted\">This page is empty.</p>");
    }

    private static void Contents(StringBuilder sb, PrintContentsDoc d)
    {
        Head(sb, d.Root.Title, null, PrintFormat.ContentsSummary(d.Root));
        void Walk(IReadOnlyList<ContentsNode> nodes, int depth)
        {
            foreach (var n in nodes)
            {
                var section = n.Kind != ContentsKind.Page;
                sb.Append("<div class=\"cn").Append(section ? " sec" : "").Append("\" style=\"margin-left:").Append(depth * 28).Append("px\">")
                  .Append(Esc((n.Icon is { Length: > 0 } ? n.Icon + " " : "") + (n.Title.Length == 0 ? "Untitled" : n.Title))).Append("</div>");
                Walk(n.Children, depth + 1);
            }
        }
        Walk(d.Root.Children, 0);
    }

    // ---- blocks ----

    private static string Pad(PBlock b) => b.Indent > 0 ? " style=\"margin-left:" + b.Indent * 28 + "px\"" : "";

    private static void Blocks(StringBuilder sb, IReadOnlyList<PBlock> blocks, Func<string, string?>? img)
    {
        foreach (var b in blocks)
        {
            switch (b)
            {
                case PText t when t.Marker is not null || t.Check is not null:
                    sb.Append("<div class=\"item\"").Append(Pad(b)).Append("><span class=\"mk\">").Append(t.Check is { } c ? (c ? "&#9745;" : "&#9744;") : Esc(t.Marker)).Append("</span><span class=\"tx")
                      .Append(t.Summary ? " sum" : "").Append("\">").Append(Spans(t.Spans)).Append("</span></div>");
                    break;
                case PText t:
                    var tag = t.Kind switch { PKind.H1 => "h1", PKind.H2 => "h2", PKind.H3 => "h3", _ => "p" };
                    sb.Append('<').Append(tag).Append(tag == "p" ? "" : " class=\"b\"").Append(Pad(b)).Append('>').Append(t.Spans.Count == 0 ? "&nbsp;" : Spans(t.Spans)).Append("</").Append(tag).Append('>');
                    break;
                case PTask k:
                    sb.Append("<div class=\"task").Append(k.Missing ? " miss" : k.Done ? " done" : "").Append("\"").Append(Pad(b)).Append("><span class=\"mk\">").Append(k.Done ? "&#9745;" : "&#9744;")
                      .Append("</span><span><span class=\"tt\">").Append(Esc(k.Missing ? "Task not available" : k.Title.Length == 0 ? "Untitled task" : k.Title)).Append("</span>");
                    if (!k.Missing && k.Meta.Length > 0) sb.Append("<span class=\"meta\">").Append(Esc(k.Meta)).Append("</span>");
                    sb.Append("</span></div>");
                    break;
                case PCode c2: sb.Append("<pre").Append(Pad(b)).Append('>').Append(Esc(c2.Text)).Append("</pre>"); break;
                case PRule: sb.Append("<hr").Append(Pad(b)).Append('>'); break;
                case PImage i:
                    var uri = i.Src.Length > 0 ? img?.Invoke(i.Src) : null;
                    if (uri is not null) sb.Append("<img").Append(Pad(b)).Append(" alt=\"").Append(Esc(i.Alt)).Append("\" src=\"").Append(uri).Append("\"")
                        .Append(i.Width >= PImage.PaperWide ? " style=\"width:100%;break-inside:avoid\"" : i.Width > 0 ? " style=\"max-width:" + Math.Round(i.Width).ToString(CultureInfo.InvariantCulture) + "px\"" : "").Append('>');
                    else sb.Append("<div class=\"ph\" style=\"width:").Append(Math.Round(i.Width > 0 ? Math.Min(i.Width, 600) : 300).ToString(CultureInfo.InvariantCulture)).Append("px;height:")
                        .Append(Math.Round(i.Height > 0 ? Math.Min(i.Height, 400) : 150).ToString(CultureInfo.InvariantCulture)).Append("px\">").Append(Esc(i.Alt)).Append("</div>");
                    break;
                case PFile f: sb.Append("<div class=\"file\"").Append(Pad(b)).Append(">&#128206; ").Append(Esc(f.Name)).Append("</div>"); break;
                case PQuote q: sb.Append("<blockquote").Append(Pad(b)).Append('>'); Blocks(sb, q.Blocks, img); sb.Append("</blockquote>"); break;
                case PCallout co:
                    sb.Append("<div class=\"callout\"").Append(Pad(b)).Append("><span class=\"em\">").Append(Esc(co.Emoji)).Append("</span><div class=\"in\">"); Blocks(sb, co.Blocks, img); sb.Append("</div></div>");
                    break;
                case PTable tb:
                    sb.Append("<table").Append(Pad(b)).Append('>');
                    foreach (var r in tb.Rows)
                    {
                        sb.Append("<tr>");
                        foreach (var cell in r)
                        {
                            var ct = cell.Header ? "th" : "td";
                            sb.Append('<').Append(ct).Append(cell.ColSpan > 1 ? " colspan=\"" + cell.ColSpan + "\"" : "").Append(cell.RowSpan > 1 ? " rowspan=\"" + cell.RowSpan + "\"" : "").Append('>');
                            Blocks(sb, cell.Blocks, img);
                            sb.Append("</").Append(ct).Append('>');
                        }
                        sb.Append("</tr>");
                    }
                    sb.Append("</table>");
                    break;
            }
        }
    }

    private static string Color(string? name, bool highlight)
    {
        if (string.IsNullOrEmpty(name)) return "";
        if (name.StartsWith('#') && name.Length == 7) return name;
        return (highlight ? TextColors.Highlight(name, false) : TextColors.Text(name, false)) ?? "";
    }

    private static string Spans(IReadOnlyList<PSpan> spans)
    {
        var sb = new StringBuilder();
        foreach (var s in spans)
        {
            var open = new StringBuilder(); var close = new StringBuilder();
            void Wrap(string o, string c) { open.Append(o); close.Insert(0, c); }
            if (s.Href is { Length: > 0 } h) Wrap("<a href=\"" + Esc(h) + "\">", "</a>");
            if (s.Code) Wrap("<code>", "</code>");
            if (s.Bold) Wrap("<strong>", "</strong>");
            if (s.Italic) Wrap("<em>", "</em>");
            if (s.Underline) Wrap("<u>", "</u>");
            if (s.Strike) Wrap("<s>", "</s>");
            var style = new StringBuilder();
            if (Color(s.Color, false) is { Length: > 0 } fc) style.Append("color:").Append(fc).Append(';');
            if (Color(s.Highlight, true) is { Length: > 0 } hc) style.Append("background:").Append(hc).Append(';');
            if (style.Length > 0) Wrap("<span style=\"" + style + "\">", "</span>");
            sb.Append(open).Append(Esc(s.Text)).Append(close);
        }
        return sb.ToString();
    }
}
