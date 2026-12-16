using System.Globalization;
using System.Text;

namespace Notivelo.Windows.Text;

// What a print job holds, as the web's printDoc.ts builds it: pages (a header, then the canvas boxes in a flow of rows), selections (the same with no
// notebook or date line) and contents lists. No UI types, so the rules are unit tested; Controls/PrintRender.cs lays this out on paper.

/// <summary>A run of text with its marks. Colour and highlight are the editor's colour names (or a #hex).</summary>
public sealed record PSpan(string Text, bool Bold = false, bool Italic = false, bool Underline = false, bool Strike = false, bool Code = false,
    string? Href = null, string? Color = null, string? Highlight = null);

public enum PKind { Paragraph, H1, H2, H3 }

/// <summary>A block of a box. <see cref="Indent"/> counts list, quote-less nesting levels (a list inside a list item, a task's notes, a toggle's content).</summary>
public abstract record PBlock { public int Indent { get; init; } }

/// <summary>A text line: a paragraph or heading, or a list item (<see cref="Marker"/> a bullet or a number) or a plain checklist item (<see cref="Check"/>).</summary>
public sealed record PText(PKind Kind, IReadOnlyList<PSpan> Spans) : PBlock
{
    public string? Marker { get; init; }
    public bool? Check { get; init; }
    /// <summary>A toggle's summary line (printed bold).</summary>
    public bool Summary { get; init; }
    public string Plain => string.Concat(Spans.Select(s => s.Text));
}

/// <summary>A task reference as a checklist line: box, title, then due · assignee · priority in small muted type. Missing: the task is not available.</summary>
public sealed record PTask(string Title, bool Done, string Meta, bool Missing = false) : PBlock;

public sealed record PCode(string Text) : PBlock;
public sealed record PRule : PBlock;
public sealed record PImage(string Src, string? Alt, double Width, double Height) : PBlock
{
    /// <summary>A width wider than any paper: the picture fills the line (a PDF printout's page).</summary>
    public const double PaperWide = 100000;
}
public sealed record PFile(string Name) : PBlock;
public sealed record PQuote(IReadOnlyList<PBlock> Blocks) : PBlock;
public sealed record PCallout(string Emoji, IReadOnlyList<PBlock> Blocks) : PBlock;
public sealed record PCell(IReadOnlyList<PBlock> Blocks, bool Header, int ColSpan = 1, int RowSpan = 1);
public sealed record PTable(IReadOnlyList<IReadOnlyList<PCell>> Rows) : PBlock;

/// <summary>A box of the page: where it sits on the canvas (for the reading order and the side-by-side rows), its width, and its content.</summary>
public sealed record PBox(string Id, double X, double Y, double W, bool Wide, double H, IReadOnlyList<PBlock> Blocks);

/// <summary>One stroke of handwriting: the core's outline commands and the colour (0xRRGGBBAA).</summary>
public sealed record PInk(float[] Ops, uint Color, float MinX, float MinY, float MaxX, float MaxY);

public abstract record PrintDoc;

/// <summary>One page: its title block, then the boxes. <see cref="Selection"/>: only a selection (no notebook or date line, no ink).</summary>
public sealed record PrintPageDoc(string PageId, string Title, string? Icon, string? Sub, IReadOnlyList<PBox> Boxes, bool Selection = false, IReadOnlyList<PInk>? Ink = null) : PrintDoc;

public enum ContentsKind { Notebook, Section, Page }

/// <summary>An entry of a contents list: a notebook or section with its pages and subsections under it, or a page (titles only).</summary>
public sealed record ContentsNode(ContentsKind Kind, string Id, string Title, string? Icon, IReadOnlyList<ContentsNode> Children);

public sealed record PrintContentsDoc(ContentsNode Root) : PrintDoc;

/// <summary>What goes to the printer: the name of the job (the PDF's file name) and its documents, each starting a new sheet.</summary>
/// <summary>A print job. <see cref="Paper"/>: the sheets' colour (#rrggbb, "Print page colour"); null is white.</summary>
public sealed record PrintJob(string Name, IReadOnlyList<PrintDoc> Docs, string? Paper = null);

/// <summary>A row of the page's print flow: the boxes left to right and the share of the width each takes.</summary>
public sealed record PRow(IReadOnlyList<string> Ids, IReadOnlyList<double> Widths);

/// <summary>The geometry a box needs for the flow.</summary>
public readonly record struct PGeom(string Id, double X, double Y, double W, bool Wide, double H);

public static class PrintFlow
{
    /// <summary>Printable width in CSS px of the narrower of A4 and Letter with the web's margins (printDoc.ts PAPER_WIDTH_PX).</summary>
    public const double PaperWidth = 670;
    /// <summary>A column narrower than this is too cramped: the row is stacked instead.</summary>
    public const double MinColumn = 200;
    public const double ColumnGap = 24;

    /// <summary>Top to bottom, then left to right (the id breaks exact ties).</summary>
    public static List<PGeom> ReadingOrder(IEnumerable<PGeom> boxes) =>
        boxes.OrderBy(b => b.Y).ThenBy(b => b.X).ThenBy(b => b.Id, StringComparer.Ordinal).ToList();

    private static bool OverlapsX(PGeom a, PGeom b) => a.X < b.X + b.W && b.X < a.X + a.W;

    /// <summary>The web's printRows: boxes beside each other on the canvas (their vertical ranges overlap and they don't overlap sideways) print side by side, sized in
    /// proportion to their canvas widths, when every column still gets <see cref="MinColumn"/>; otherwise one under the other. Wide boxes print alone.</summary>
    public static List<PRow> Rows(IReadOnlyList<PGeom> boxes, double paperWidth = PaperWidth)
    {
        var groups = new List<List<PGeom>>();
        var cur = new List<PGeom>();
        var bottom = double.NegativeInfinity;
        foreach (var b in ReadingOrder(boxes))
        {
            var joins = cur.Count > 0 && !b.Wide && !cur[0].Wide && b.Y < bottom && cur.All(o => !OverlapsX(o, b));
            if (joins) { cur.Add(b); bottom = Math.Max(bottom, b.Y + b.H); }
            else
            {
                if (cur.Count > 0) groups.Add(cur);
                cur = new List<PGeom> { b };
                bottom = b.Y + b.H;
            }
        }
        if (cur.Count > 0) groups.Add(cur);

        var rows = new List<PRow>();
        foreach (var g in groups)
        {
            var cols = g.OrderBy(b => b.X).ThenBy(b => b.Y).ToList();
            if (cols.Count == 1) { rows.Add(new PRow(new[] { cols[0].Id }, new[] { 1.0 })); continue; }
            var total = cols.Sum(b => Math.Max(1, b.W));
            var usable = paperWidth - ColumnGap * (cols.Count - 1);
            var widths = cols.Select(b => Math.Max(1, b.W) / total).ToList();
            if (widths.All(f => f * usable >= MinColumn)) rows.Add(new PRow(cols.Select(b => b.Id).ToList(), widths));
            else foreach (var b in ReadingOrder(g)) rows.Add(new PRow(new[] { b.Id }, new[] { 1.0 }));
        }
        return rows;
    }

    /// <summary>Every picture source a job draws (the renderer loads them before it lays anything out).</summary>
    public static List<string> ImageSources(PrintJob job)
    {
        var o = new HashSet<string>();
        void Walk(IEnumerable<PBlock> blocks)
        {
            foreach (var b in blocks)
                switch (b)
                {
                    case PImage i: if (i.Src.Length > 0) o.Add(i.Src); break;
                    case PQuote q: Walk(q.Blocks); break;
                    case PCallout c: Walk(c.Blocks); break;
                    case PTable t: foreach (var r in t.Rows) foreach (var cell in r) Walk(cell.Blocks); break;
                }
        }
        foreach (var d in job.Docs.OfType<PrintPageDoc>()) foreach (var b in d.Boxes) Walk(b.Blocks);
        return o.ToList();
    }

    /// <summary>Rough canvas height of a box from its blocks, for a box nobody measured (a page that is not open).</summary>
    public static double EstimateHeight(IReadOnlyList<PBlock> blocks)
    {
        double h = 16;
        foreach (var b in blocks)
            h += b switch
            {
                PImage => 240,
                PTable t => 36 * Math.Max(1, t.Rows.Count),
                PCode => 120,
                _ => 30,
            };
        return h;
    }
}

/// <summary>Words of a print job that the tests read and the sheets show.</summary>
public static class PrintFormat
{
    /// <summary>"12 Nov" (this year) or "12 Nov 2027": paper outlives "Tomorrow" (printDue in printDoc.ts). <paramref name="date"/> is yyyy-MM-dd.</summary>
    public static string Due(string date, string? time, DateOnly today, CultureInfo? culture = null)
    {
        culture ??= CultureInfo.CurrentCulture;
        if (!DateOnly.TryParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)) return date;
        var day = d.Year == today.Year ? d.ToString("d MMM", culture) : d.ToString("d MMM yyyy", culture);
        return string.IsNullOrEmpty(time) ? day : day + " " + Notivelo.Windows.Data.TaskLogic.FormatTime(time, culture);
    }

    /// <summary>due · assignee · P1 (priority only above "none", which is 4 in the core; 0 is none too).</summary>
    public static string TaskMeta(string? due, string? assignee, int priority) =>
        string.Join(" · ", new[] { due, assignee, priority is > 0 and < 4 ? "P" + priority : null }.Where(s => !string.IsNullOrEmpty(s)));

    /// <summary>The line under a page's title: "Notebook › Section · 12 Nov 2026" (parts that are empty are left out).</summary>
    public static string? Sub(string path, DateTime? updated, CultureInfo? culture = null)
    {
        culture ??= CultureInfo.CurrentCulture;
        var parts = new[] { path, updated is { } u ? u.ToString("d MMM yyyy", culture) : "" }.Where(s => s.Length > 0).ToList();
        return parts.Count == 0 ? null : string.Join(" · ", parts);
    }

    /// <summary>"3 sections · 12 pages" (parts that are zero are left out); a notebook's are sections, a section's subsections.</summary>
    public static string ContentsSummary(ContentsNode root)
    {
        int sections = 0, pages = 0;
        void Walk(ContentsNode n, bool top)
        {
            if (n.Kind == ContentsKind.Page) pages++;
            else if (!top && n.Kind == ContentsKind.Section) sections++;
            foreach (var c in n.Children) Walk(c, false);
        }
        Walk(root, true);
        string Plural(int n, string one) => $"{n} {one}{(n == 1 ? "" : "s")}";
        return string.Join(" · ", new[] { sections > 0 ? Plural(sections, root.Kind == ContentsKind.Notebook ? "section" : "subsection") : "", pages > 0 ? Plural(pages, "page") : "" }.Where(s => s.Length > 0));
    }

    /// <summary>The print job's name for a selection or a page: its title, else "Untitled".</summary>
    public static string JobTitle(string? title) => string.IsNullOrWhiteSpace(title) ? "Untitled" : title.Trim();
}

/// <summary>The words of a print job as plain lines, for the tests and the NOTIVELO_TEST_PRINT readout: one line per block, nested ones indented.</summary>
public static class PrintReadout
{
    public static string Of(PrintJob job)
    {
        var sb = new StringBuilder();
        sb.Append("job=").Append(job.Name).Append(";docs=").Append(job.Docs.Count).Append('\n');
        foreach (var d in job.Docs)
        {
            switch (d)
            {
                case PrintPageDoc p:
                    sb.Append(p.Selection ? "selection=" : "page=").Append(p.Title).Append(";icon=").Append(p.Icon ?? "").Append(";sub=").Append(p.Sub ?? "")
                      .Append(";boxes=").Append(p.Boxes.Count).Append(";ink=").Append(p.Ink?.Count ?? 0).Append('\n');
                    foreach (var r in PrintFlow.Rows(p.Boxes.Select(b => new PGeom(b.Id, b.X, b.Y, b.W, b.Wide, b.H)).ToList()))
                        sb.Append("row:").Append(string.Join("+", r.Ids)).Append('\n');
                    foreach (var b in p.Boxes) Blocks(sb, b.Blocks, 1);
                    break;
                case PrintContentsDoc c:
                    sb.Append("contents=").Append(c.Root.Title).Append(";summary=").Append(PrintFormat.ContentsSummary(c.Root)).Append('\n');
                    Contents(sb, c.Root.Children, 1);
                    break;
            }
        }
        return sb.ToString();
    }

    private static void Contents(StringBuilder sb, IReadOnlyList<ContentsNode> nodes, int depth)
    {
        foreach (var n in nodes)
        {
            sb.Append(' ', depth * 2).Append(n.Kind == ContentsKind.Page ? "page: " : "section: ").Append(n.Icon is { Length: > 0 } i ? i + " " : "").Append(n.Title.Length == 0 ? "Untitled" : n.Title).Append('\n');
            Contents(sb, n.Children, depth + 1);
        }
    }

    public static void Blocks(StringBuilder sb, IReadOnlyList<PBlock> blocks, int depth)
    {
        foreach (var b in blocks)
        {
            var pad = new string(' ', (depth + b.Indent) * 2);
            switch (b)
            {
                case PText t:
                    var tag = t.Check is { } c ? (c ? "[x] " : "[ ] ") : t.Marker is { } m ? m + " " : "";
                    sb.Append(pad).Append(t.Kind switch { PKind.H1 => "h1: ", PKind.H2 => "h2: ", PKind.H3 => "h3: ", _ => "p: " }).Append(tag).Append(t.Plain.Replace("\n", " / ")).Append('\n');
                    break;
                case PTask k: sb.Append(pad).Append(k.Missing ? "task: Task not available" : $"task[{(k.Done ? "x" : " ")}]: {k.Title}{(k.Meta.Length > 0 ? " · " + k.Meta : "")}").Append('\n'); break;
                case PCode c2: sb.Append(pad).Append("code: ").Append(c2.Text.Replace("\n", " / ")).Append('\n'); break;
                case PRule: sb.Append(pad).Append("rule\n"); break;
                case PImage i: sb.Append(pad).Append("image: ").Append(i.Alt ?? i.Src).Append('\n'); break;
                case PFile f: sb.Append(pad).Append("file: ").Append(f.Name).Append('\n'); break;
                case PQuote q: sb.Append(pad).Append("quote:\n"); Blocks(sb, q.Blocks, depth + b.Indent + 1); break;
                case PCallout co: sb.Append(pad).Append("callout ").Append(co.Emoji).Append(":\n"); Blocks(sb, co.Blocks, depth + b.Indent + 1); break;
                case PTable tb:
                    sb.Append(pad).Append("table ").Append(tb.Rows.Count).Append('x').Append(tb.Rows.Count == 0 ? 0 : tb.Rows.Max(r => r.Count)).Append('\n');
                    foreach (var r in tb.Rows)
                        sb.Append(pad).Append("  | ").Append(string.Join(" | ", r.Select(cell => string.Join(" ", cell.Blocks.OfType<PText>().Select(x => x.Plain))))).Append('\n');
                    break;
            }
        }
    }
}
