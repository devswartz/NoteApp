using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;
using N = Notivelo.Native;

namespace Notivelo.Windows.Tests;

/// <summary>left7: what a print job holds (the web's printDoc.ts), the flow of rows, selection cut from the editor's clipboard HTML, contents-only lists, the PDF file's
/// structure, and the Settings > Security > Locked notes words.</summary>
public class Left7RulesTests
{
    // ---- building blocks of the core's typed content ----

    private static N.ContentNode Node(N.NodeKind k, N.ContentNode[]? kids = null, N.Attr[]? attrs = null, N.TextRun[]? runs = null, string[]? markers = null) =>
        new(k, attrs ?? Array.Empty<N.Attr>(), runs ?? Array.Empty<N.TextRun>(), kids ?? Array.Empty<N.ContentNode>(), markers ?? Array.Empty<string>());

    private static N.ContentNode Txt(string t, params N.Mark[] marks) => Node(new N.NodeKind.Text(), runs: new[] { new N.TextRun(t, marks) });
    private static N.ContentNode Para(params N.ContentNode[] kids) => Node(new N.NodeKind.Paragraph(), kids);
    private static N.ContentNode Para(string t) => Para(Txt(t));
    private static N.Attr Num(string n, double v) => new(n, new N.AttrValue.Number(v));
    private static N.Attr Str(string n, string v) => new(n, new N.AttrValue.Text(v));
    private static N.Attr Flag(string n, bool v) => new(n, new N.AttrValue.Bool(v));

    private static PrintContent Content(Func<string, PTask?>? task = null) => new(task ?? (_ => null), id => id == "p1" ? "Plan" : null);

    private static string Words(IReadOnlyList<PBlock> blocks)
    {
        var sb = new StringBuilder();
        PrintReadout.Blocks(sb, blocks, 0);
        return sb.ToString();
    }

    // ---- box content as print blocks ----

    [Fact]
    public void Headings_paragraphs_and_marks_come_through()
    {
        var blocks = Content().Blocks(new[]
        {
            Node(new N.NodeKind.Heading(), new[] { Txt("Agenda") }, new[] { Num("level", 2) }),
            Para(Txt("plain "), Txt("bold", new N.Mark.Bold()), Txt(" link", new N.Mark.Link("https://a.b"))),
        });
        Assert.Equal(2, blocks.Count);
        Assert.Equal(PKind.H2, ((PText)blocks[0]).Kind);
        var spans = ((PText)blocks[1]).Spans;
        Assert.True(spans[1].Bold);
        Assert.Equal("https://a.b", spans[2].Href);
        Assert.True(spans[2].Underline);
    }

    [Fact]
    public void An_ordered_list_prints_the_cores_markers_and_a_nested_bullet_list_sits_one_level_in()
    {
        var item = Node(new N.NodeKind.ListItem(), new[] { Para("b"), Node(new N.NodeKind.BulletList(), new[] { Node(new N.NodeKind.ListItem(), new[] { Para("inner") }) }) });
        var list = Node(new N.NodeKind.OrderedList(), new[] { Node(new N.NodeKind.ListItem(), new[] { Para("a") }), item }, markers: new[] { "3.", "4." });
        var lines = Content().Blocks(new[] { list }).Cast<PText>().ToList();
        Assert.Equal(new[] { "3.", "4.", "◦" }, lines.Select(l => l.Marker).ToArray());
        Assert.Equal(new[] { 0, 0, 1 }, lines.Select(l => l.Indent).ToArray());
        Assert.Equal("inner", lines[2].Plain);
    }

    [Fact]
    public void A_checklist_item_keeps_its_ticked_state()
    {
        var list = Node(new N.NodeKind.TaskList(), new[]
        {
            Node(new N.NodeKind.TaskItem(), new[] { Para("done") }, new[] { Flag("checked", true) }),
            Node(new N.NodeKind.TaskItem(), new[] { Para("open") }, new[] { Flag("checked", false) }),
        });
        var lines = Content().Blocks(new[] { list }).Cast<PText>().ToList();
        Assert.True(lines[0].Check);
        Assert.False(lines[1].Check);
    }

    [Fact]
    public void A_task_reference_is_a_checklist_line_with_its_notes_indented_under_it()
    {
        var node = Node(new N.NodeKind.TaskRef(), new[] { Para("a note") }, new[] { Str("taskId", "t1") });
        var blocks = Content(id => id == "t1" ? new PTask("Ship it", true, "12 Nov · P1") : null).Blocks(new[] { node });
        var task = Assert.IsType<PTask>(blocks[0]);
        Assert.Equal("Ship it", task.Title);
        Assert.True(task.Done);
        Assert.Equal(1, blocks[1].Indent);
        Assert.Contains("task[x]: Ship it · 12 Nov · P1", Words(blocks));
    }

    [Fact]
    public void A_task_the_workspace_does_not_have_prints_as_not_available()
    {
        var blocks = Content().Blocks(new[] { Node(new N.NodeKind.TaskRef(), attrs: new[] { Str("taskId", "gone") }) });
        Assert.True(Assert.IsType<PTask>(blocks[0]).Missing);
        Assert.Contains("Task not available", Words(blocks));
    }

    [Fact]
    public void A_table_keeps_its_rows_header_cells_and_spans()
    {
        var head = Node(new N.NodeKind.TableRow(), new[]
        {
            Node(new N.NodeKind.TableHeader(), new[] { Para("Name") }, new[] { Num("colspan", 2) }),
        });
        var row = Node(new N.NodeKind.TableRow(), new[] { Node(new N.NodeKind.TableCell(), new[] { Para("a") }), Node(new N.NodeKind.TableCell(), new[] { Para("b") }) });
        var table = Assert.IsType<PTable>(Content().Blocks(new[] { Node(new N.NodeKind.Table(), new[] { head, row }) })[0]);
        Assert.Equal(2, table.Rows.Count);
        Assert.True(table.Rows[0][0].Header);
        Assert.Equal(2, table.Rows[0][0].ColSpan);
        Assert.Equal(2, table.Rows[1].Count);
    }

    [Fact]
    public void A_callout_keeps_its_emoji_a_toggle_prints_open_and_images_and_files_are_blocks()
    {
        var blocks = Content().Blocks(new[]
        {
            Node(new N.NodeKind.Callout(), new[] { Para("careful") }, new[] { Str("emoji", "⚠️") }),
            Node(new N.NodeKind.Details(), new[] { Node(new N.NodeKind.DetailsSummary(), new[] { Txt("More") }), Node(new N.NodeKind.DetailsContent(), new[] { Para("hidden text") }) }),
            Node(new N.NodeKind.Image(), attrs: new[] { Str("src", "u/a.png"), Str("alt", "A chart"), Num("width", 300) }),
            Node(new N.NodeKind.FileAttachment(), attrs: new[] { Str("name", "plan.pdf") }),
        });
        Assert.Equal("⚠️", Assert.IsType<PCallout>(blocks[0]).Emoji);
        Assert.True(((PText)blocks[1]).Summary);
        Assert.Equal("hidden text", ((PText)blocks[2]).Plain);
        Assert.Equal(1, blocks[2].Indent);
        var img = Assert.IsType<PImage>(blocks[3]);
        Assert.Equal(("u/a.png", "A chart", 300.0), (img.Src, img.Alt, img.Width));
        Assert.Equal("plan.pdf", Assert.IsType<PFile>(blocks[4]).Name);
    }

    [Fact]
    public void A_page_link_prints_the_pages_title()
    {
        var blocks = Content().Blocks(new[] { Para(Node(new N.NodeKind.PageLink(), attrs: new[] { Str("pageId", "p1") })) });
        Assert.Equal("Plan", ((PText)blocks[0]).Plain);
    }

    [Fact]
    public void Colour_names_and_highlights_are_kept_on_the_span()
    {
        var blocks = Content().Blocks(new[] { Para(Txt("red", new N.Mark.TextColor("red")), Txt("hl", new N.Mark.Highlight(null))) });
        var spans = ((PText)blocks[0]).Spans;
        Assert.Equal("red", spans[0].Color);
        Assert.Equal("yellow", spans[1].Highlight);
    }

    // ---- the task line ----

    [Fact]
    public void A_due_date_prints_with_the_year_only_when_it_is_not_this_year()
    {
        var today = new DateOnly(2026, 11, 28);
        var c = CultureInfo.InvariantCulture;
        Assert.Equal("12 Nov", PrintFormat.Due("2026-11-12", null, today, c));
        Assert.Equal("12 Nov 2027", PrintFormat.Due("2027-11-12", null, today, c));
        Assert.Equal("12 Nov 09:30", PrintFormat.Due("2026-11-12", "09:30", today, c));
        Assert.Equal("not a date", PrintFormat.Due("not a date", null, today, c));
    }

    [Fact]
    public void The_task_meta_is_due_then_assignee_then_a_priority_above_none()
    {
        Assert.Equal("12 Nov · Sam · P1", PrintFormat.TaskMeta("12 Nov", "Sam", 1));
        Assert.Equal("Sam", PrintFormat.TaskMeta(null, "Sam", 4));
        Assert.Equal("", PrintFormat.TaskMeta(null, null, 0));
        Assert.Equal("P3", PrintFormat.TaskMeta("", null, 3));
    }

    [Fact]
    public void The_line_under_a_pages_title_has_the_path_and_the_date()
    {
        var c = CultureInfo.InvariantCulture;
        Assert.Equal("Work › Notes · 3 Feb 2026", PrintFormat.Sub("Work › Notes", new DateTime(2026, 2, 3), c));
        Assert.Equal("Work", PrintFormat.Sub("Work", null, c));
        Assert.Null(PrintFormat.Sub("", null, c));
        Assert.Equal("Untitled", PrintFormat.JobTitle("  "));
        Assert.Equal("Plan", PrintFormat.JobTitle(" Plan "));
    }

    // ---- the flow of rows ----

    private static PGeom G(string id, double x, double y, double w, double h, bool wide = false) => new(id, x, y, w, wide, h);

    [Fact]
    public void Boxes_beside_each_other_print_as_columns_in_proportion_to_their_widths()
    {
        var rows = PrintFlow.Rows(new[] { G("a", 20, 20, 240, 100), G("b", 300, 30, 240, 100) });
        var row = Assert.Single(rows);
        Assert.Equal(new[] { "a", "b" }, row.Ids);
        Assert.Equal(0.5, row.Widths[0], 3);
    }

    [Fact]
    public void Boxes_that_would_be_cramped_or_do_not_share_a_height_stack()
    {
        // four 240-wide columns do not each get 200 of 670
        var four = Enumerable.Range(0, 4).Select(i => G("b" + i, i * 260, 20, 240, 100)).ToList();
        Assert.Equal(4, PrintFlow.Rows(four).Count);
        // boxes one under the other are never columns
        Assert.Equal(2, PrintFlow.Rows(new[] { G("a", 20, 20, 240, 100), G("b", 20, 400, 240, 100) }).Count);
        // boxes that overlap sideways stack too
        Assert.Equal(2, PrintFlow.Rows(new[] { G("a", 20, 20, 300, 100), G("b", 200, 30, 300, 100) }).Count);
    }

    [Fact]
    public void A_wide_box_prints_alone_and_rows_come_in_reading_order()
    {
        var rows = PrintFlow.Rows(new[] { G("low", 20, 500, 300, 50), G("wide", 0, 0, 686, 80, true), G("beside", 400, 10, 240, 50) });
        Assert.Equal(new[] { "wide", "beside", "low" }, rows.Select(r => string.Join("+", r.Ids)).ToArray());
    }

    [Fact]
    public void Equal_positions_break_the_tie_by_id()
    {
        Assert.Equal(new[] { "a", "b" }, PrintFlow.ReadingOrder(new[] { G("b", 5, 5, 10, 10), G("a", 5, 5, 10, 10) }).Select(g => g.Id).ToArray());
    }

    // ---- the readout the test hook writes ----

    [Fact]
    public void The_readout_names_the_job_the_page_its_rows_and_its_blocks()
    {
        var doc = new PrintPageDoc("p", "Meeting", "📝", "Work › Notes · 3 Feb 2026",
            new[] { new PBox("a", 0, 0, 300, true, 50, new PBlock[] { new PText(PKind.H1, new[] { new PSpan("Agenda") }), new PTask("Send it", false, "P1") }) });
        var text = PrintReadout.Of(new PrintJob("Meeting", new PrintDoc[] { doc }));
        Assert.Contains("job=Meeting;docs=1", text);
        Assert.Contains("page=Meeting;icon=📝;sub=Work › Notes · 3 Feb 2026;boxes=1", text);
        Assert.Contains("row:a", text);
        Assert.Contains("h1: Agenda", text);
        Assert.Contains("task[ ]: Send it · P1", text);
    }

    [Fact]
    public void Every_picture_of_a_job_is_listed_once_even_inside_a_table_or_a_callout()
    {
        var img = new PImage("u/a.png", null, 0, 0);
        var cell = new PCell(new PBlock[] { img }, false);
        var box = new PBox("a", 0, 0, 1, true, 0, new PBlock[] { img, new PTable(new[] { new[] { cell } }), new PCallout("💡", new PBlock[] { new PImage("u/b.png", null, 0, 0) }) });
        var list = PrintFlow.ImageSources(new PrintJob("x", new PrintDoc[] { new PrintPageDoc("p", "t", null, null, new[] { box }) }));
        Assert.Equal(new[] { "u/a.png", "u/b.png" }, list.OrderBy(s => s).ToArray());
    }

    // ---- print selection: the editor's clipboard HTML ----

    [Fact]
    public void A_cut_of_two_lines_keeps_the_paragraphs_marks_and_links()
    {
        var blocks = PrintHtml.Parse("<p>the <strong>end</strong> of</p><p><em>this</em> <a href=\"https://x.y\">line</a></p>");
        Assert.Equal(2, blocks.Count);
        var a = ((PText)blocks[0]).Spans;
        Assert.Equal(new[] { "the ", "end", " of" }, a.Select(s => s.Text).ToArray());
        Assert.True(a[1].Bold);
        var b = ((PText)blocks[1]).Spans;
        Assert.True(b[0].Italic);
        Assert.Equal("https://x.y", b[2].Href);
    }

    [Fact]
    public void A_selection_of_headings_and_lists_keeps_the_markers_and_the_nesting()
    {
        var html = "<h2>Plan</h2><ul><li><p>one</p><ul><li><p>inner</p></li></ul></li></ul><ol><li><p>first</p></li><li><p>second</p></li></ol>";
        var blocks = PrintHtml.Parse(html).Cast<PText>().ToList();
        Assert.Equal(PKind.H2, blocks[0].Kind);
        Assert.Equal(new[] { "•", "◦", "1.", "2." }, blocks.Skip(1).Select(b => b.Marker).ToArray());
        Assert.Equal(new[] { 0, 1, 0, 0 }, blocks.Skip(1).Select(b => b.Indent).ToArray());
    }

    [Fact]
    public void Checklist_items_print_as_boxes_and_entities_are_decoded()
    {
        var blocks = PrintHtml.Parse("<ul data-type=\"taskList\"><li><p>Tom &amp; Jerry &lt;3</p></li></ul>").Cast<PText>().ToList();
        Assert.Single(blocks);
        Assert.False(blocks[0].Check);
        Assert.Equal("Tom & Jerry <3", blocks[0].Plain);
    }

    [Fact]
    public void Quotes_code_rules_images_and_files_are_blocks_and_a_task_reference_brings_its_notes()
    {
        var html = "<blockquote><p>wise</p></blockquote><pre><code>a &lt; b\nc</code></pre><hr><img src=\"u/x.png\">" +
                   "<div data-name=\"plan.pdf\" data-type=\"file\" class=\"file-card\"><a href=\"u\">plan.pdf</a></div>" +
                   "<div data-type=\"task-ref\" data-task-id=\"t1\"><div data-task-children><p>note</p></div></div><p>after</p>";
        var blocks = PrintHtml.Parse(html, id => new PTask("Task " + id, false, ""));
        Assert.IsType<PQuote>(blocks[0]);
        Assert.Equal("a < b\nc", Assert.IsType<PCode>(blocks[1]).Text);
        Assert.IsType<PRule>(blocks[2]);
        Assert.Equal("u/x.png", Assert.IsType<PImage>(blocks[3]).Src);
        Assert.Equal("plan.pdf", Assert.IsType<PFile>(blocks[4]).Name);
        Assert.Equal("Task t1", Assert.IsType<PTask>(blocks[5]).Title);
        Assert.Equal(1, blocks[6].Indent);              // the notes sit under the task
        Assert.Equal("note", ((PText)blocks[6]).Plain);
        Assert.Equal(0, blocks[7].Indent);              // what follows does not
    }

    [Fact]
    public void A_cut_inside_one_line_is_one_paragraph_and_a_hard_break_stays_a_break()
    {
        var blocks = PrintHtml.Parse("<p>half a<br>line</p>");
        Assert.Equal("half a\nline", Assert.IsType<PText>(Assert.Single(blocks)).Plain);
        Assert.Equal("half a\nline", PrintHtml.PlainText(blocks));
        Assert.Empty(PrintHtml.Parse(""));
    }

    // ---- contents only, and which pages a section or notebook print holds ----

    private static Notebook Book()
    {
        var sub = new Section("s2", "Sub", "#000", new[] { new PageSummary("p3", "Third", 0), new PageSummary("p4", "Locked one", 0, null, true) }, Array.Empty<Section>());
        var top = new Section("s1", "Top", "#000", new[] { new PageSummary("p1", "First", 0, "📝"), new PageSummary("p2", "Second", 0) }, new[] { sub });
        var other = new Section("s3", "Other", "#000", new[] { new PageSummary("p5", "Fifth", 0) }, Array.Empty<Section>());
        return new Notebook("nb", "Work", "W", "#000", false, new[] { top, other });
    }

    [Fact]
    public void The_pages_of_a_section_come_in_tree_order_its_own_first_then_each_subsection()
    {
        var nb = Book();
        Assert.Equal(new[] { "p1", "p2", "p3", "p4" }, PrintPlan.PageIds(nb.Sections[0], true).ToArray());
        Assert.Equal(new[] { "p1", "p2", "p3", "p4", "p5" }, PrintPlan.PageIds(nb, true).ToArray());
    }

    [Fact]
    public void Locked_pages_print_only_while_the_locked_notes_are_unlocked()
    {
        var nb = Book();
        Assert.DoesNotContain("p4", PrintPlan.PageIds(nb, false));
        Assert.Equal(1, PrintPlan.LockedCount(nb.Sections));
    }

    [Fact]
    public void A_contents_list_nests_sections_and_pages_with_titles_only()
    {
        var root = PrintPlan.ContentsOf(Book());
        Assert.Equal(ContentsKind.Notebook, root.Kind);
        Assert.Equal(new[] { "Top", "Other" }, root.Children.Select(c => c.Title).ToArray());
        var top = root.Children[0];
        Assert.Equal(new[] { "First", "Second", "Sub" }, top.Children.Select(c => c.Title).ToArray());   // a section's pages, then its subsections
        Assert.Equal("📝", top.Children[0].Icon);
        Assert.Equal("3 sections · 5 pages", PrintFormat.ContentsSummary(root));
        Assert.Equal("1 subsection · 4 pages", PrintFormat.ContentsSummary(PrintPlan.ContentsOf(Book().Sections[0])));
        var text = PrintReadout.Of(new PrintJob("Work contents", new PrintDoc[] { new PrintContentsDoc(root) }));
        Assert.Contains("contents=Work;summary=3 sections · 5 pages", text);
        Assert.Contains("    page: Third", text);
    }

    [Fact]
    public void The_question_and_the_empty_sentences_name_what_is_being_printed()
    {
        Assert.Contains("contents list of its sections and pages", PrintPlan.Question(true, "Work"));
        Assert.Contains("“Top”", PrintPlan.Question(false, "Top"));
        Assert.Contains("subsections", PrintPlan.Question(false, "Top"));
        Assert.Equal("This notebook has no pages to print", PrintPlan.NothingToPrint(true));
    }

    // ---- the PDF file ----

    [Fact]
    public void A_pdf_has_a_catalog_a_page_per_sheet_the_pictures_and_a_correct_cross_reference_table()
    {
        var jpeg = new byte[] { 0xFF, 0xD8, 1, 2, 3, 0xFF, 0xD9 };
        var bytes = PdfWriter.Build("Plan: 1", new[] { new PdfSheet(jpeg, 10, 20), new PdfSheet(jpeg, 10, 20) }, PdfWriter.A4Width, PdfWriter.A4Height);
        var text = Encoding.Latin1.GetString(bytes);
        Assert.StartsWith("%PDF-1.4", text);
        Assert.EndsWith("%%EOF\n", text);
        Assert.Contains("/Count 2", text);
        Assert.Equal(2, Regex.Matches(text, "/Type /Page /").Count);
        Assert.Contains("/MediaBox [0 0 595.28 841.89]", text);
        Assert.Contains("/Filter /DCTDecode", text);
        Assert.Contains("<FEFF", text);   // the title as a UTF-16 string
        // every object starts where the table says
        var xref = int.Parse(text[(text.LastIndexOf("startxref\n", StringComparison.Ordinal) + 10)..].Split('\n')[0]);
        Assert.StartsWith("xref", text[xref..]);
        var entries = text[xref..].Split('\n').Skip(3).TakeWhile(l => l.EndsWith(" n ")).ToList();
        Assert.Equal(3 + 2 * 3, entries.Count);
        for (var i = 0; i < entries.Count; i++)
            Assert.StartsWith($"{i + 1} 0 obj", text[int.Parse(entries[i][..10])..]);
    }

    [Fact]
    public void The_sheet_is_a4_where_the_metric_system_is_used_and_letter_elsewhere()
    {
        Assert.Equal((PdfWriter.A4Width, PdfWriter.A4Height), PdfWriter.PaperFor(true));
        Assert.Equal((PdfWriter.LetterWidth, PdfWriter.LetterHeight), PdfWriter.PaperFor(false));
    }

    // ---- Settings > Security > Locked notes ----

    [Fact]
    public void The_locked_notes_rows_say_what_is_set_and_what_the_button_does()
    {
        Assert.Equal("Set · 1 locked page", PageToolRules.PasswordLine(true, 1));
        Assert.Equal("Set · 3 locked pages", PageToolRules.PasswordLine(true, 3));
        Assert.StartsWith("Not set yet.", PageToolRules.PasswordLine(false, 0));
        Assert.Equal("Create…", PageToolRules.PasswordButton(false));
        Assert.Equal("Change…", PageToolRules.PasswordButton(true));
        Assert.StartsWith("Unlocked.", PageToolRules.StatusLine(true));
        Assert.StartsWith("Locked: open a locked page", PageToolRules.StatusLine(false));
    }

    [Theory]
    [InlineData("abcde", "abcde", "Use at least 6 characters.")]
    [InlineData("abcdef", "abcdeg", "The two passwords differ.")]
    [InlineData("abcdef", "abcdef", null)]
    public void The_locked_notes_password_needs_six_characters_and_the_same_twice(string first, string again, string? problem) =>
        Assert.Equal(problem, PageToolRules.PasswordProblem(first, again));

    [Fact]
    public void The_password_is_at_most_72_bytes_counted_in_utf8()
    {
        Assert.Null(PageToolRules.PasswordProblem(new string('a', 72), new string('a', 72)));
        Assert.Equal("Use at most 72 characters.", PageToolRules.PasswordProblem(new string('a', 73), new string('a', 73)));
        Assert.Equal("Use at most 72 characters.", PageToolRules.PasswordProblem(new string('é', 37), new string('é', 37)));   // 74 bytes
    }

    [Fact]
    public void A_lock_state_carries_the_count_and_the_devices_and_defaults_to_none()
    {
        var plain = new LockInfo(true, false);
        Assert.Equal(0, plain.LockedPages);
        Assert.Null(plain.Devices);
        var full = new LockInfo(true, true, 2, new[] { new LockDevice("d1", "Sam's iPhone") });
        Assert.Equal("Sam's iPhone", full.Devices![0].Label);
    }
}
