using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left14: toggles, filter popover rules, locked reset, quiet hours.</summary>
public class Left14RulesTests
{
    [Fact]
    public void A_line_belongs_to_the_toggle_of_its_summary()
    {
        var lines = new (bool, bool)[] { (false, false), (true, false), (false, true), (false, true), (false, false), (true, false), (false, true) };
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 0));
        Assert.Equal(0, ToggleRules.IndexOfLine(lines, 1));
        Assert.Equal(0, ToggleRules.IndexOfLine(lines, 3));
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 4));
        Assert.Equal(1, ToggleRules.IndexOfLine(lines, 5));
        Assert.Equal(1, ToggleRules.IndexOfLine(lines, 6));
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 9));
    }

    [Fact]
    public void A_flip_turns_the_documents_state_over_and_goes_when_toggles_come_or_go()
    {
        Assert.True(ToggleRules.IsOpen(false, true));
        Assert.False(ToggleRules.IsOpen(false, false));
        Assert.False(ToggleRules.IsOpen(true, true));
        var flips = new HashSet<int> { 1 };
        Assert.Same(flips, ToggleRules.KeepFlips(flips, 2, 2));
        Assert.Empty(ToggleRules.KeepFlips(flips, 2, 3));
        Assert.Equal("Collapse toggle", ToggleRules.MenuText(true));
        Assert.Equal("Expand toggle", ToggleRules.MenuText(false));
    }

    [Fact]
    public void Quiet_hours_rows_name_the_workspace_only_when_there_are_several()
    {
        Assert.Equal("Quiet hours", NotificationExtrasRules.QuietTitle("Home", 1));
        Assert.Equal("Quiet hours \u00B7 Home", NotificationExtrasRules.QuietTitle("Home", 2));
    }

    [Fact]
    public void Setting_and_clearing_quiet_hours_keeps_one_window_per_workspace()
    {
        var list = new[] { new QuietWindow("a", "22:00", "07:00") };
        var set = NotificationExtrasRules.With(list, new QuietWindow("a", "23:00", "06:30"));
        Assert.Single(set);
        Assert.Equal("23:00", NotificationExtrasRules.Find(set, "a")!.Start);
        var two = NotificationExtrasRules.With(set, new QuietWindow("b", "20:00", "08:00"));
        Assert.Equal(2, two.Count);
        Assert.Null(NotificationExtrasRules.Find(NotificationExtrasRules.Without(two, "a"), "a"));
        Assert.Single(NotificationExtrasRules.Without(two, "a"));
    }

    [Fact]
    public void The_feed_row_and_the_test_result_use_the_webs_words()
    {
        Assert.StartsWith("Copy this private link", NotificationExtrasRules.FeedHint(true, true));
        Assert.StartsWith("On. Reset the link", NotificationExtrasRules.FeedHint(true, false));
        Assert.StartsWith("Subscribe to your tasks", NotificationExtrasRules.FeedHint(false, false));
        Assert.Equal("webcal://x.test/a.ics", NotificationExtrasRules.WebcalUrl("https://x.test/a.ics"));
        Assert.Equal("webcal://x.test/a.ics", NotificationExtrasRules.WebcalUrl("http://x.test/a.ics"));
        Assert.Equal("Test sent to 1 destination", NotificationExtrasRules.TestResult(1));
        Assert.Equal("Test sent to 3 destinations", NotificationExtrasRules.TestResult(3));
        Assert.StartsWith("Nothing to send to", NotificationExtrasRules.TestResult(0));
    }

    [Fact]
    public void The_reset_code_is_six_digits_and_spaces_are_forgiven()
    {
        Assert.Null(LockResetRules.CodeProblem("123456"));
        Assert.Null(LockResetRules.CodeProblem(" 123 456 "));
        Assert.NotNull(LockResetRules.CodeProblem("12345"));
        Assert.NotNull(LockResetRules.CodeProblem("12345a"));
        Assert.Equal("123456", LockResetRules.Clean(" 123 456\n"));
        Assert.Contains("a@b.c", LockResetRules.AskLine("a@b.c"));
    }
}
