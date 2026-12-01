using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left16RulesTests
{
    private static readonly (string, string)[] Langs = { ("", "Auto-detect"), ("rust", "Rust"), ("xml", "HTML / XML") };

    [Fact]
    public void The_code_language_label_is_the_choices_label()
    {
        Assert.Equal("Auto-detect", CodeLanguageRules.Label(null, Langs));
        Assert.Equal("Auto-detect", CodeLanguageRules.Label("", Langs));
        Assert.Equal("Rust", CodeLanguageRules.Label("rust", Langs));
        Assert.Equal("HTML / XML", CodeLanguageRules.Label("xml", Langs));
        Assert.Equal("zig", CodeLanguageRules.Label("zig", Langs));
    }

    [Fact]
    public void The_menu_adds_an_unknown_language_first_and_the_args_are_json()
    {
        Assert.Equal(3, CodeLanguageRules.Menu(Langs, "rust").Count);
        var m = CodeLanguageRules.Menu(Langs, "zig");
        Assert.Equal(("zig", "zig"), m[0]);
        Assert.Equal(4, m.Count);
        Assert.Equal("{\"language\":\"rust\"}", CodeLanguageRules.Args("rust"));
        Assert.Equal("{\"language\":\"\"}", CodeLanguageRules.Args(""));
    }

    [Fact]
    public void Table_columns_are_equal_until_a_width_is_stored()
    {
        var e = TableColumnRules.Edges(null, 3, 300);
        Assert.Equal(new[] { 0.0, 100, 200, 300 }, e);
        // a stored width stays as it is; the others share the rest
        e = TableColumnRules.Edges(new double[] { 0, 150, 0 }, 3, 300);
        Assert.Equal(new[] { 0.0, 75, 225, 300 }, e);
        // narrow free columns keep their minimum, so the table can run wider than the box
        e = TableColumnRules.Edges(new double[] { 280, 0, 0 }, 3, 300);
        Assert.Equal(new[] { 0.0, 280, 340, 400 }, e);
    }

    [Fact]
    public void A_dragged_column_is_whole_points_and_not_below_the_minimum()
    {
        Assert.Equal(130, TableColumnRules.Dragged(100, 29.6));
        Assert.Equal(25, TableColumnRules.Dragged(100, -400));
        Assert.Equal("{\"col\":1,\"width\":130}", TableColumnRules.Args(1, 130));
    }

    [Fact]
    public void Stored_widths_reach_the_table_map_per_grid_column()
    {
        var doc = DocInfo.Parse("{\"type\":\"doc\",\"content\":[{\"type\":\"table\",\"content\":[{\"type\":\"tableRow\",\"content\":[" +
            "{\"type\":\"tableCell\",\"attrs\":{\"colspan\":2,\"colwidth\":[100,0]},\"content\":[{\"type\":\"paragraph\"}]}," +
            "{\"type\":\"tableCell\",\"content\":[{\"type\":\"paragraph\"}]}]}," +
            "{\"type\":\"tableRow\",\"content\":[" +
            "{\"type\":\"tableCell\",\"content\":[{\"type\":\"paragraph\"}]},{\"type\":\"tableCell\",\"attrs\":{\"colwidth\":[60]},\"content\":[{\"type\":\"paragraph\"}]},{\"type\":\"tableCell\",\"content\":[{\"type\":\"paragraph\"}]}]}]}]}");
        Assert.Equal(100, doc.TableSpans[0][0][0].ColWidth![0]);
        Assert.Null(doc.TableSpans[0][0][1].ColWidth);
    }

    [Fact]
    public void A_y_is_on_the_grid_within_half_a_point()
    {
        Assert.True(PageSettingsRules.OnGrid(0));
        Assert.True(PageSettingsRules.OnGrid(56.3));
        Assert.True(PageSettingsRules.OnGrid(83.8));
        Assert.False(PageSettingsRules.OnGrid(40));
    }
}
