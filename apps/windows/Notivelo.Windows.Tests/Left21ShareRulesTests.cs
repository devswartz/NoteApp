using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left21ShareRulesTests
{
    private static ShareContent C(string text, string? url = null, string? title = null) => ShareRules.Content(ShareRules.Normalise(text, url, title));

    [Fact]
    public void A_text_that_is_only_a_link_is_the_link()
    {
        var i = ShareRules.Normalise("  https://example.com/a  ", null, null);
        Assert.Equal("https://example.com/a", i.Url);
        Assert.Equal("", i.Text);
    }

    [Fact]
    public void Only_http_links_count_and_a_text_equal_to_the_link_is_dropped()
    {
        Assert.Null(ShareRules.Normalise("hi", "file:///c:/x", null).Url);
        Assert.Null(ShareRules.Normalise("hi", "javascript:alert(1)", null).Url);
        var i = ShareRules.Normalise("https://a.example", "https://a.example", null);
        Assert.Equal("", i.Text);
        Assert.Equal("https://a.example", i.Url);
        Assert.Equal("https://a.example/x y", ShareRules.Normalise("https://a.example/x y", null, null).Text);   // spaces: text, not a link
    }

    [Fact]
    public void Sizes_are_capped_and_empty_things_cannot_be_saved()
    {
        Assert.Equal(20000, ShareRules.Normalise(new string('x', 30000), null, null).Text.Length);
        Assert.Equal(300, ShareRules.Normalise("a", null, new string('t', 400)).Title!.Length);
        Assert.False(ShareRules.CanSave(ShareRules.Normalise("  ", null, " ")));
        Assert.True(ShareRules.CanSave(ShareRules.Normalise("", "https://a.example", null)));
        Assert.Equal("Nothing to share", ShareRules.Preview(ShareRules.Normalise("", null, null)));
    }

    [Fact]
    public void The_first_line_is_the_title_and_the_rest_are_paragraphs()
    {
        var c = C("Buy milk\n\nand eggs\n  and bread ");
        Assert.Equal("Buy milk", c.Title);
        Assert.Equal(new[] { "and eggs", "and bread" }, c.Paragraphs);
        Assert.Equal("Buy milk", c.QuickAdd);
    }

    [Fact]
    public void A_title_from_the_sender_wins_and_the_text_keeps_every_line()
    {
        var c = C("line one\nline two", "https://www.example.com/p", "Page title");
        Assert.Equal("Page title", c.Title);
        Assert.Equal(new[] { "line one", "line two" }, c.Paragraphs);
        Assert.Equal("Page title https://www.example.com/p", c.QuickAdd);
    }

    [Fact]
    public void A_bare_link_is_titled_by_its_host_without_www()
    {
        var c = C("", "https://www.example.com/path");
        Assert.Equal("example.com", c.Title);
        Assert.Equal("https://www.example.com/path", c.QuickAdd);
        Assert.Empty(c.Paragraphs);
    }

    [Fact]
    public void A_long_first_line_is_cut_for_the_title_and_kept_as_a_paragraph()
    {
        var long_ = new string('a', 150);
        var c = C(long_ + "\nnext");
        Assert.Equal(120, c.Title.Length);
        Assert.Equal(new[] { long_, "next" }, c.Paragraphs);
        Assert.Equal(150, c.QuickAdd.Length);
        Assert.Equal(200, C(new string('b', 300)).QuickAdd.Length);
    }

    [Fact]
    public void Nothing_to_name_it_by_gives_Shared_note() => Assert.Equal("Shared note", ShareRules.Content(new SharedItem("", null, null)).Title);

    [Fact]
    public void The_note_body_is_escaped_text_then_the_link()
    {
        Assert.Null(ShareRules.BodyMarkdown(C("just a title")));
        var md = ShareRules.BodyMarkdown(C("Title\n# not a heading\n1. not a list *x*", "https://a.example/p(1)"));
        Assert.Equal("\\# not a heading\n\n1\\. not a list \\*x\\*\n\n[https://a.example/p(1)](https://a.example/p%281%29)", md);
    }

    [Fact]
    public void Shared_notes_go_to_Inbox_else_the_first_section()
    {
        static Section S(string id, string name, params Section[] kids) => new(id, name, "#000", Array.Empty<PageSummary>(), kids);
        static Notebook N(string id, params Section[] s) => new(id, id, "N", "#000", false, s);
        Assert.Null(ShareRules.InboxSection(new[] { N("n1") }));
        Assert.Equal("s1", ShareRules.InboxSection(new[] { N("n1", S("s1", "Work"), S("s2", "Home")) }));
        Assert.Equal("s3", ShareRules.InboxSection(new[] { N("n1", S("s1", "Work")), N("n2", S("s2", "x", S("s3", " inbox "))) }));
    }

    [Fact]
    public void The_saved_toast_names_the_section_used()
    {
        static Section S(string id, string name, params Section[] kids) => new(id, name, "#000", Array.Empty<PageSummary>(), kids);
        static Notebook N(string id, params Section[] s) => new(id, id, "N", "#000", false, s);
        var books = new[] { N("n1", S("s1", "Work", S("s4", "Ideas"))), N("n2", S("s3", " Inbox ")) };
        Assert.Equal("Saved to Inbox", ShareRules.SavedTo(books, "s3"));
        Assert.Equal("Saved to Ideas", ShareRules.SavedTo(books, "s4"));
        Assert.Equal("Saved", ShareRules.SavedTo(books, "gone"));
    }

    [Fact]
    public void An_item_survives_the_trip_to_the_running_app()
    {
        var i = ShareRules.Normalise("hello\nworld", "https://a.example", "T");
        Assert.Equal(i, ShareRules.FromWire(ShareRules.ToWire(i)));
        Assert.Null(ShareRules.FromWire("not json"));
        Assert.Null(ShareRules.FromWire(ShareRules.ToWire(new SharedItem("", null, null))));
        Assert.Null(ShareRules.FromWire(null));
    }
}
