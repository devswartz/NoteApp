using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left22SpellRulesTests
{
    private static string[] Found(string text, params (int, int)[] skip) =>
        SpellRules.Words(text, skip).Select(w => text.Substring(w.Start, w.Len)).ToArray();

    [Fact]
    public void Plain_words_are_found_with_offsets()
    {
        var w = SpellRules.Words("Thsi is wrng", null);
        Assert.Equal(new[] { (0, 4), (5, 2), (8, 4) }, w.Select(x => (x.Start, x.Len)).ToArray());
    }

    [Fact]
    public void Punctuation_ends_a_word_and_apostrophes_stay_inside()
    {
        Assert.Equal(new[] { "don't", "stop", "it\u2019s" }, Found("don't, stop; it\u2019s."));
        Assert.Equal(new[] { "dog", "house" }, Found("dog-house"));
    }

    [Fact]
    public void Quotes_around_a_word_are_not_part_of_it() => Assert.Equal(new[] { "hello" }, Found("'hello'"));

    [Fact]
    public void Urls_emails_and_paths_are_skipped() =>
        Assert.Equal(new[] { "see", "and" }, Found("see https://exmple.com/pge and bob@exmple.com www.exmple.com C:\\Usrs\\me"));

    [Fact]
    public void Digits_underscores_and_all_caps_are_skipped() =>
        Assert.Equal(new[] { "word" }, Found("abc123 NASA snake_case word 4th USB2"));

    [Fact]
    public void Single_letters_are_skipped() => Assert.Equal(new[] { "to" }, Found("a I x to"));

    [Fact]
    public void Skip_ranges_drop_touching_words() => Assert.Equal(new[] { "one", "three" }, Found("one two three", (4, 7)));

    [Fact]
    public void Non_ascii_letters_count() => Assert.Equal(new[] { "caf\u00e9", "\u00fcber" }, Found("caf\u00e9 \u00fcber"));

    [Fact]
    public void Object_replacement_chars_split_words() => Assert.Equal(new[] { "ab", "cd" }, Found("ab\uFFFCcd"));

    [Theory]
    [InlineData(5, 4, 4, false)]
    [InlineData(5, 4, 5, true)]
    [InlineData(5, 4, 7, true)]
    [InlineData(5, 4, 9, true)]
    [InlineData(5, 4, 10, false)]
    public void Caret_rule(int start, int len, int caret, bool inside) => Assert.Equal(inside, SpellRules.CaretInside(start, len, caret));

    [Fact]
    public void Entries_cap_dedupe_and_number_the_ids()
    {
        var e = SpellRules.Entries("thsi", new[] { "this", "this", "", "thus", "thesis", "thick", "thin", "thaw", "tush" });
        Assert.Equal(7, e.Count);
        Assert.Equal(new[] { "this", "thus", "thesis", "thick", "thin" }, e.Take(5).Select(x => x.Text).ToArray());
        Assert.Equal(new[] { "spell-suggestion-0", "spell-suggestion-1", "spell-suggestion-2", "spell-suggestion-3", "spell-suggestion-4", "spell-ignore", "spell-add" }, e.Select(x => x.Id).ToArray());
        Assert.Equal("ignore", e[5].Kind);
        Assert.Equal("add", e[6].Kind);
    }

    [Fact]
    public void Entries_without_suggestions_still_offer_ignore_and_add() =>
        Assert.Equal(new[] { "spell-ignore", "spell-add" }, SpellRules.Entries("zzq", Array.Empty<string>()).Select(x => x.Id).ToArray());

    [Fact]
    public void Case_follows_the_original()
    {
        Assert.Equal("The", SpellRules.MatchCase("Teh", "the"));
        Assert.Equal("the", SpellRules.MatchCase("teh", "the"));
        Assert.Equal("the", SpellRules.MatchCase("TEh", "the"));
    }

    [Fact]
    public void Languages_fall_back_to_en_US()
    {
        Assert.Equal(new[] { "de-DE", "en-US" }, SpellRules.Languages("de-DE").ToArray());
        Assert.Equal(new[] { "en-US" }, SpellRules.Languages("en-US").ToArray());
        Assert.Equal(new[] { "en-US" }, SpellRules.Languages(null).ToArray());
    }
}
