using Notivelo.Native;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The "To Talk About:" page (blank on Windows): h3 headings, a link, an empty bullet, a bullet whose first child is a list, deep nesting.</summary>
public class BlankPageTests
{
    private sealed class Tasks : TaskCallbacks
    {
        public string NewId() => Guid.NewGuid().ToString();
        public void Create(string id, string title, bool done) { }
        public void Delete(string id) { }
        public bool Restore(string id) => false;
        public string? Title(string id) => null;
        public void SetTitle(string id, string title) { }
    }

    internal const string Html =
        "<h3>What does it take to bring an app to market?</h3>" +
        "<p>Good stuff from Google: <a href=\"https://share.google/aimode/x\">https://share.google/aimode/x</a></p>" +
        "<h3>Roadmap</h3>" +
        "<ul><li><p>Suggested Values:</p><ul><li><p>Simplicity</p></li></ul></li></ul>" +
        "<h3>Future Features</h3><p>At some point.</p>" +
        "<ul><li><p>TALK ABOUT</p></li><li><p>We should think through Workspaces:</p></li><li><p></p></li>" +
        "<li><ul><li><p>What is the utility?</p><ul><li><p>We have Sections</p><ul><li><p>OPTION 1</p><ul><li><p>Workspace 1</p><ul><li><p>Notebook 2</p>" +
        "<ul><li><p>Section 1</p><ul><li><p>Page</p></li><li><p>Subsection</p><ul><li><p>Page</p></li></ul></li></ul></li></ul></li></ul></li></ul></li></ul></li></ul></li></ul></li></ul>";

    internal static EditorSession Page()
    {
        var s = EditorSession.Open(new byte[] { 0, 0 }, "default", new Tasks());
        Assert.True(s.Paste(Html, ""));
        return s;
    }

    [Fact]
    public void Every_line_of_the_page_lays_out_with_the_text_helpers()
    {
        var s = Page();
        var r = s.ViewRender();
        var lines = r.View.Lines;
        Assert.Contains("Subsection", r.View.Text);
        var doc = DocInfo.Parse(s.State().DocJson);
        TableMap.Find(lines, doc.Tables, doc.TableSpans);
        ViewLine? prev = null;
        foreach (var l in lines)
        {
            RunMap.TextOf(r.View.Text, l);
            RunMap.Resolve(l);
            Metrics.Indent(l);
            Metrics.Of(l);
            Metrics.GapAbove(prev, l);
            if (prev is not null) Metrics.StartsNewList(prev, l);
            prev = l;
        }
    }
    private static ContentMapper Mapper() => new(_ => null, id => id);

    private static PageInfo Info() => NvCore.ReadPage(Page().EncodeUpdateSince(Array.Empty<byte>()));

    [Fact]
    public void A_document_page_is_one_wide_box_with_all_its_text()
    {
        var boxes = PageBoxes.Of(Info(), Mapper());
        var box = Assert.Single(boxes);
        Assert.Equal(("default", (string?)null, true), (box.Field, box.Id, box.Wide));
        var text = string.Join(" ", box.Blocks.Select(b => b.Text));
        Assert.Contains("What does it take", text);
        Assert.Contains("https://share.google/aimode/x", text);
        Assert.Contains("Subsection", text);
        Assert.Contains(box.Blocks, b => b.Kind == BlockKind.Heading3);
        Assert.Contains(box.Blocks, b => b.Spans?.Any(sp => sp.Href is not null) == true);
        Assert.True(box.Blocks.Max(b => b.Indent) >= 6);
    }

    [Fact]
    public void A_canvas_page_with_text_left_in_default_still_shows_it()
    {
        // the bug: an (empty) box makes the page a canvas, and only its boxes were shown: the page looked blank
        var info = Info();
        info = info with
        {
            Kind = PageKind.Canvas,
            Boxes = new[] { new PageBox("b1", 40, 300, 400, 3, false) },
            Content = info.Content.Append(new BoxContent("b1", Array.Empty<ContentNode>())).ToArray(),
        };
        var boxes = PageBoxes.Of(info, Mapper());
        Assert.Equal(2, boxes.Count);
        Assert.Equal("default", boxes[0].Field);
        Assert.Null(boxes[0].Id);                 // not a canvas box: never moved, resized or deleted as one
        Assert.True(boxes[0].Z < boxes[1].Z);
        Assert.Contains(boxes[0].Blocks, b => b.Text.Contains("Subsection"));
        Assert.Equal(("box:b1", "b1"), (boxes[1].Field, boxes[1].Id));
    }

    [Fact]
    public void A_canvas_page_with_an_empty_default_shows_only_its_boxes()
    {
        var info = NvCore.ReadPage(new byte[] { 0, 0 });
        info = info with { Kind = PageKind.Canvas, Boxes = new[] { new PageBox("b1", 0, 0, 400, 0, true) }, Content = info.Content.Append(new BoxContent("b1", Array.Empty<ContentNode>())).ToArray() };
        Assert.Equal("box:b1", Assert.Single(PageBoxes.Of(info, Mapper())).Field);
    }

    [Fact]
    public void An_unknown_node_shows_as_its_text_and_is_reported()
    {
        var heard = new List<string>();
        ContentMapper.Unknown = heard.Add;
        try
        {
            var run = new TextRun("from a newer app", Array.Empty<Mark>());
            var text = new ContentNode(new NodeKind.Text(), Array.Empty<Attr>(), new[] { run }, Array.Empty<ContentNode>(), Array.Empty<string>());
            var odd = new ContentNode(new NodeKind.Unknown("sparkle"), Array.Empty<Attr>(), Array.Empty<TextRun>(), new[] { text }, Array.Empty<string>());
            var para = new ContentNode(new NodeKind.Paragraph(), Array.Empty<Attr>(), Array.Empty<TextRun>(), new[] { text }, Array.Empty<string>());
            var blocks = Mapper().Blocks(new[] { odd, para });
            Assert.Equal(new[] { "from a newer app", "from a newer app" }, blocks.Select(b => b.Text));
            Assert.Single(heard);
        }
        finally { ContentMapper.Unknown = null; }
    }
}
