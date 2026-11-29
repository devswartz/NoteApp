using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left8: page settings patching and the rule-line grid, the confirmation screen's resend wait, feedback limits, the export file name and the read-only gating of a page in the Trash.</summary>
public class Left8RulesTests
{
    // ---- page colour and rule lines ----

    [Theory]
    [InlineData("colour", "blue", "blue", null)]
    [InlineData("colour", "Grey", "grey", null)]
    [InlineData("colour", "none", "none", null)]
    [InlineData("rules", "grid", null, "grid")]
    [InlineData("rules", "LINES", null, "lines")]
    [InlineData("rules", "none", null, "none")]
    public void A_ribbon_choice_patches_one_setting_and_leaves_the_other_alone(string kind, string value, string? color, string? rules)
    {
        var p = PageSettingsRules.Patch(kind, value);
        Assert.NotNull(p);
        Assert.Equal(color, p!.Value.Color);
        Assert.Equal(rules, p.Value.Rules);
    }

    [Theory]
    [InlineData("colour", "orange")]
    [InlineData("colour", "grid")]
    [InlineData("rules", "blue")]
    [InlineData("width", "full")]
    [InlineData("colour", "")]
    public void An_unknown_kind_or_value_sends_nothing(string kind, string value) => Assert.Null(PageSettingsRules.Patch(kind, value));

    [Fact]
    public void Every_ribbon_menu_item_is_a_setting_the_core_knows()
    {
        foreach (var c in PageSettingsRules.Colours) Assert.NotNull(PageSettingsRules.Patch("colour", c));
        foreach (var r in PageSettingsRules.Lines) Assert.NotNull(PageSettingsRules.Patch("rules", r));
        Assert.Equal(Enum.GetNames<PageColour>().Select(n => n.ToLowerInvariant()), PageSettingsRules.Colours);
        Assert.Equal(Enum.GetNames<RuleLines>().Select(n => n.ToLowerInvariant()), PageSettingsRules.Lines);
    }

    [Fact]
    public void The_page_title_reports_the_settings_and_whether_it_can_be_changed()
    {
        Assert.Equal("colour=blue;rules=grid;trashed=0;edit=1", PageSettingsRules.Readout(PageColour.Blue, RuleLines.Grid, false, true));
        Assert.Equal("colour=none;rules=none;trashed=1;edit=0", PageSettingsRules.Readout(PageColour.None, RuleLines.None, true, false));
        Assert.Equal("colour=none;rules=lines;trashed=0;edit=0", PageSettingsRules.Readout(PageColour.None, RuleLines.Lines, false, false));
    }

    [Fact]
    public void Names_follow_the_enums()
    {
        Assert.Equal("purple", PageSettingsRules.ColourName(PageColour.Purple));
        Assert.Equal("grid", PageSettingsRules.RulesName(RuleLines.Grid));
    }

    [Theory]
    [InlineData(0, 0)]
    [InlineData(13, 0)]
    [InlineData(14, 28)]
    [InlineData(41, 28)]
    [InlineData(43, 56)]
    [InlineData(-20, 0)]
    [InlineData(280, 280)]
    public void A_box_y_snaps_to_the_nearest_whole_unit_never_negative(double y, double snapped) => Assert.Equal(snapped, PageSettingsRules.SnapY(y));

    [Fact]
    public void Boxes_sit_on_the_grid_only_with_rule_lines_on()
    {
        Assert.Equal(101.5, PageSettingsRules.BoxY(101.5, RuleLines.None));
        Assert.Equal(112, PageSettingsRules.BoxY(101.5, RuleLines.Lines));
        Assert.Equal(84, PageSettingsRules.BoxY(90, RuleLines.Grid));
    }

    [Fact]
    public void An_arrow_nudge_moves_a_whole_line_on_the_grid()
    {
        Assert.Equal(56, PageSettingsRules.NudgeY(30, up: false));   // 28 + 28
        Assert.Equal(0, PageSettingsRules.NudgeY(10, up: true));
        Assert.Equal(28, PageSettingsRules.NudgeY(56, up: true));
    }

    [Theory]
    [InlineData(28, 0)]
    [InlineData(0, 0)]
    [InlineData(27.6, 0)]      // already within half a point of a line
    [InlineData(10, 18)]
    [InlineData(30, 26)]
    [InlineData(55.9, 0)]
    public void A_block_is_padded_up_to_the_next_whole_unit(double bottom, double pad) => Assert.Equal(pad, PageSettingsRules.PadToUnit(bottom), 2);

    [Fact]
    public void A_change_needs_a_connected_page_the_person_may_edit_that_is_not_in_the_trash()
    {
        Assert.Null(PageSettingsRules.Refusal(false, true, true));
        Assert.Equal(TrashRules.ReadOnlyWords, PageSettingsRules.Refusal(true, true, true));
        Assert.Equal("You can only view this page.", PageSettingsRules.Refusal(false, false, true));
        Assert.Contains("isn't connected", PageSettingsRules.Refusal(false, true, false));
    }

    // ---- Check your email: resend ----

    [Fact]
    public void Resend_waits_a_minute_after_a_send_and_after_a_429()
    {
        Assert.Equal(60, ResendRules.CooldownSeconds);
        Assert.Equal(60, ResendRules.CooldownAfterError(429));
        Assert.Equal(0, ResendRules.CooldownAfterError(500));
        Assert.Equal(0, ResendRules.CooldownAfterError(null));
    }

    [Fact]
    public void The_resend_button_counts_down_and_is_off_while_it_waits_or_sends()
    {
        Assert.Equal("Resend email", ResendRules.Label(0, false));
        Assert.Equal("Sending…", ResendRules.Label(0, true));
        Assert.Equal("Resend email (42s)", ResendRules.Label(42, false));
        Assert.True(ResendRules.Enabled(0, false));
        Assert.False(ResendRules.Enabled(1, false));
        Assert.False(ResendRules.Enabled(0, true));
        Assert.Equal("We sent a new link to demo@example.com. Older links no longer work.", ResendRules.Sent("demo@example.com"));
    }

    // ---- feedback ----

    [Fact]
    public void Feedback_is_one_to_4000_characters()
    {
        Assert.False(FeedbackRules.CanSend(""));
        Assert.False(FeedbackRules.CanSend("   \n "));
        Assert.True(FeedbackRules.CanSend("a"));
        Assert.True(FeedbackRules.CanSend(new string('x', 4000)));
        Assert.False(FeedbackRules.CanSend(new string('x', 4001)));
        Assert.True(FeedbackRules.TooLong(new string('x', 4001)));
        Assert.Equal("12 / 4000", FeedbackRules.Counter("hello world!"));
    }

    [Fact]
    public void A_refused_draft_says_why()
    {
        Assert.Equal("Write something first.", FeedbackRules.Problem(" "));
        Assert.Equal("Use at most 4000 characters.", FeedbackRules.Problem(new string('x', 4001)));
        Assert.Null(FeedbackRules.Problem("It crashes when I paste."));
    }

    [Fact]
    public void The_sixth_message_in_an_hour_is_held_back()
    {
        var now = new DateTimeOffset(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);
        var sent = Enumerable.Range(0, 5).Select(i => now.AddMinutes(-50 + i * 10)).ToList();   // -50, -40, -30, -20, -10
        var problem = FeedbackRules.RateProblem(sent, now);
        Assert.NotNull(problem);
        Assert.Contains("5 messages in the last hour", problem);
        Assert.Contains("10 minutes", problem);                       // the oldest ages out in ten
        Assert.Null(FeedbackRules.RateProblem(sent.Skip(1), now));    // four is fine
    }

    [Fact]
    public void Old_sends_do_not_count()
    {
        var now = new DateTimeOffset(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);
        var sent = Enumerable.Range(0, 5).Select(i => now.AddMinutes(-61 - i)).ToList();
        Assert.Null(FeedbackRules.RateProblem(sent, now));
        Assert.Empty(FeedbackRules.Recent(sent, now));
        Assert.Single(FeedbackRules.Recent(new[] { now.AddMinutes(-59) }, now));
    }

    [Fact]
    public void The_page_line_is_the_in_app_path_with_no_query()
    {
        Assert.Equal("/w/ws1/p/pg9", FeedbackRules.PagePath("ws1", "page", "pg9"));
        Assert.Equal("/w/ws1/notes", FeedbackRules.PagePath("ws1", "page", null));
        Assert.Equal("/w/ws1/notes", FeedbackRules.PagePath("ws1", "notes", null));
        Assert.Equal("/w/ws1/tasks/today", FeedbackRules.PagePath("ws1", "tasks", null));
        Assert.Equal("/w/ws1/tasks/calendar", FeedbackRules.PagePath("ws1", "calendar", null));
        Assert.Equal("/w/ws1/settings", FeedbackRules.PagePath("ws1", "settings", null));
        Assert.Null(FeedbackRules.PagePath(null, "page", "x"));
        Assert.DoesNotContain("?", FeedbackRules.PagePath("ws1", "page", "pg9"));
    }

    // ---- export my data ----

    [Theory]
    [InlineData("Notivelo data - Demo User.zip", "Notivelo data - Demo User.zip")]
    [InlineData("", "notivelo-data.zip")]
    [InlineData(null, "notivelo-data.zip")]
    [InlineData("   ", "notivelo-data.zip")]
    [InlineData("my-data", "my-data.zip")]
    [InlineData("a/b:c*d?.ZIP", "a_b_c_d_.ZIP")]
    [InlineData("name...", "name.zip")]
    public void The_export_is_saved_under_a_safe_zip_name(string? suggested, string expected) => Assert.Equal(expected, ExportRules.FileName(suggested));

    [Fact]
    public void A_long_name_is_cut_and_still_ends_in_zip()
    {
        var n = ExportRules.FileName(new string('n', 300) + ".zip");
        Assert.EndsWith(".zip", n);
        Assert.True(n.Length <= 130);
    }

    // ---- a page in the Trash ----

    [Theory]
    [InlineData(false, true, PageState.Live, true)]
    [InlineData(true, true, PageState.Live, false)]       // in the Trash: read-only
    [InlineData(false, false, PageState.Live, false)]     // a viewer
    [InlineData(false, true, PageState.Connecting, false)]
    [InlineData(false, true, PageState.Locked, false)]
    public void Text_can_be_changed_only_on_a_live_page_outside_the_Trash(bool trashed, bool canEdit, PageState state, bool expected) =>
        Assert.Equal(expected, TrashRules.CanEditText(trashed, canEdit, state));

    [Fact]
    public void Tasks_on_a_trashed_page_stay_usable()
    {
        Assert.True(TrashRules.TasksUsable(true));
        Assert.True(TrashRules.TasksUsable(false));
    }

    [Fact]
    public void The_banner_and_restore_words_match_the_web()
    {
        Assert.Equal("This page is in the Trash. It is read-only until you restore it.", TrashRules.ReadOnlyWords);
        Assert.Equal("Restored", TrashRules.RestoredNote(null));
        Assert.Equal("Restored", TrashRules.RestoredNote(""));
        Assert.Equal("Restored to Ideas", TrashRules.RestoredNote("Ideas"));
    }

    [Fact]
    public void A_page_record_defaults_to_not_trashed()
    {
        var p = new NotePage("a", "A", "", "", "#fff", Array.Empty<string>(), PageColour.None, RuleLines.None, Array.Empty<CanvasBox>(), 0, 0);
        Assert.False(p.Trashed);
        Assert.True(p.CanEdit);
        Assert.True((p with { Trashed = true, CanEdit = false }).Trashed);
    }
}
