using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class PrintHtmlDocTests
{
    private static PrintJob Job(params PBlock[] blocks) =>
        new("Job", new PrintDoc[] { new PrintPageDoc("p1", "Title", null, "Notebook", new[] { new PBox("a", 0, 0, 400, true, 100, blocks) }) });

    [Fact]
    public void Text_is_escaped_and_marks_become_tags()
    {
        var html = PrintHtmlDoc.Build(Job(
            new PText(PKind.H1, new[] { new PSpan("A <b> & c") }),
            new PText(PKind.Paragraph, new[] { new PSpan("bold", Bold: true), new PSpan(" link", Href: "https://x.y/?a=1&b=2") })));
        Assert.Contains("<h1 class=\"b\">A &lt;b&gt; &amp; c</h1>", html);
        Assert.Contains("<strong>bold</strong>", html);
        Assert.Contains("href=\"https://x.y/?a=1&amp;b=2\"", html);
        Assert.Contains("<h1>Title</h1>", html);
    }

    [Fact]
    public void Tasks_lists_and_tables_keep_their_words()
    {
        var html = PrintHtmlDoc.Build(Job(
            new PTask("Buy milk", true, "12 Nov"),
            new PText(PKind.Paragraph, new[] { new PSpan("item") }) { Marker = "1.", Indent = 1 },
            new PTable(new List<IReadOnlyList<PCell>> { new List<PCell> { new(new PBlock[] { new PText(PKind.Paragraph, new[] { new PSpan("H") }) }, true) } })));
        Assert.Contains("class=\"task done\"", html);
        Assert.Contains("Buy milk", html);
        Assert.Contains("margin-left:28px", html);
        Assert.Contains("<th><p>H</p></th>", html);
    }

    [Fact]
    public void A_picture_uses_the_given_source_or_a_placeholder_and_handwriting_needs_pictures()
    {
        var job = Job(new PImage("/u/a.png", "pic", 100, 50));
        Assert.Contains("src=\"data:image/png;base64,AAA\"", PrintHtmlDoc.Build(job, _ => "data:image/png;base64,AAA"));
        Assert.Contains("class=\"ph\"", PrintHtmlDoc.Build(job, _ => null));
        Assert.False(PrintHtmlDoc.NeedsPictures(job));
        var page = (PrintPageDoc)job.Docs[0];
        Assert.True(PrintHtmlDoc.NeedsPictures(new PrintJob("j", new PrintDoc[] { page with { Ink = new[] { new PInk(Array.Empty<float>(), 0, 0, 0, 1, 1) } } })));
    }

    [Fact]
    public void Every_document_after_the_first_starts_a_new_sheet()
    {
        var d = Job(new PText(PKind.Paragraph, new[] { new PSpan("x") })).Docs[0];
        var html = PrintHtmlDoc.Build(new PrintJob("j", new[] { d, d }));
        Assert.Equal(1, System.Text.RegularExpressions.Regex.Matches(html, "class=\"doc next\"").Count);
    }
}
