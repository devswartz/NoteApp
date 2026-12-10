using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left19RulesTests
{
    [Fact]
    public void A_byte_order_mark_is_dropped_from_the_file_text()
    {
        Assert.Equal("# Hi", MarkdownImportRules.Decode(new byte[] { 0xEF, 0xBB, 0xBF, (byte)'#', (byte)' ', (byte)'H', (byte)'i' }));
        Assert.Equal("é", MarkdownImportRules.Decode(new byte[] { 0xC3, 0xA9 }));
        Assert.Equal("", MarkdownImportRules.Decode(Array.Empty<byte>()));
    }

    [Fact]
    public void Only_the_first_file_names_an_untitled_page()
    {
        Assert.True(MarkdownImportRules.NamesPage(0, ""));
        Assert.True(MarkdownImportRules.NamesPage(0, null));
        Assert.True(MarkdownImportRules.NamesPage(0, "  "));
        Assert.True(MarkdownImportRules.NamesPage(0, "Untitled"));
        Assert.False(MarkdownImportRules.NamesPage(0, "Plan"));
        Assert.False(MarkdownImportRules.NamesPage(1, ""));
    }

    [Fact]
    public void The_next_box_goes_24_under_the_lowest_one()
    {
        Assert.Equal(0, MarkdownImportRules.NextY(Array.Empty<(double, double)>()));
        Assert.Equal(224, MarkdownImportRules.NextY(new[] { (0.0, 100.0), (50.0, 150.0) }));
        Assert.Equal(124, MarkdownImportRules.NextY(new[] { (10.0, 90.0) }));
    }

    [Fact]
    public void The_toast_names_the_file()
    {
        Assert.Equal("Imported notes.md", MarkdownImportRules.Imported("notes.md"));
        Assert.Contains(".markdown", MarkdownImportRules.Extensions);
    }
}
