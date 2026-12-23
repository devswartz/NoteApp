using System.Drawing;
using Notivelo.Windows.Data;
using Notivelo.Windows.UiTests;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>What the UI-test harness may photograph and how it may start the app (Notivelo.Windows.UiTests/RunRules.cs): it runs on a PC somebody uses.</summary>
public class RunRulesTests
{
    private const int App = 100;
    private static readonly Rectangle Desktop = new(-1920, 0, 3840, 1080);   // a second screen on the left
    private static ShotWindow Win(int h, int pid = App, bool visible = true, bool cloaked = false, bool minimised = false, Rectangle? frame = null) =>
        new(h, pid, visible, cloaked, minimised, frame ?? new Rectangle(0, 0, 800, 600));

    private static int[] Shown(params ShotWindow[] all) => RunRules.InPicture(all, App, Desktop).Select(w => (int)w.Handle).ToArray();

    [Fact]
    public void The_arrow_and_editing_keys_are_extended_the_others_are_not()
    {
        // PageUp, PageDown, End, Home, Left, Up, Right, Down, Insert, Delete
        Assert.All(new ushort[] { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E }, vk => Assert.True(RunRules.IsExtendedKey(vk)));
        // Backspace, Tab, Enter, Shift, Control, Alt, Escape, Space, A, number-pad 7
        Assert.All(new ushort[] { 0x08, 0x09, 0x0D, 0x10, 0x11, 0x12, 0x1B, 0x20, 0x41, 0x67 }, vk => Assert.False(RunRules.IsExtendedKey(vk)));
    }

    [Fact]
    public void A_popup_keeps_its_clear_margin_and_GDI_pixels_become_opaque()
    {
        int[] pixels = { 0, unchecked((int)0x40000000), unchecked((int)0xFF203040), 0x00102030 };
        RunRules.PopupAlpha(pixels, 4);
        Assert.Equal(new[] { 0, unchecked((int)0x40000000), unchecked((int)0xFF203040), unchecked((int)0xFF102030) }, pixels);
    }

    [Fact]
    public void A_popup_that_reports_no_alpha_at_all_is_opaque()
    {
        const int c = 0x00102030, o = unchecked((int)0xFF102030), black = unchecked((int)0xFF000000);
        int[] pixels =
        {
            c, c, c,
            c, 0, c,   // black inside what the popup shows is not margin
            c, c, c,
        };
        RunRules.PopupAlpha(pixels, 3);
        Assert.Equal(new[] { o, o, o, o, black, o, o, o, o }, pixels);
    }

    [Fact]
    public void The_black_margin_of_a_popup_is_clear_with_and_without_alpha()
    {
        const int black = unchecked((int)0xFF000000), o = unchecked((int)0xFF102030);
        int[] pixels = { black, black, black, black, 0, o, o, black };
        RunRules.PopupAlpha(pixels, 4);
        Assert.Equal(new[] { 0, 0, 0, 0, 0, o, o, 0 }, pixels);
    }

    [Fact]
    public void Only_the_started_process_is_in_the_picture_also_when_another_window_lies_on_top() =>
        Assert.Equal(new[] { 2, 4 }, Shown(Win(1, pid: 7), Win(2, frame: new Rectangle(50, 50, 100, 200)), Win(3, pid: 8), Win(4)));

    [Fact]
    public void Hidden_cloaked_minimised_empty_and_off_screen_windows_are_left_out() =>
        Assert.Equal(new[] { 6 }, Shown(Win(1, visible: false), Win(2, cloaked: true), Win(3, minimised: true, frame: new Rectangle(-32000, -32000, 160, 28)),
            Win(4, frame: new Rectangle(10, 10, 0, 0)), Win(5, frame: new Rectangle(9000, 0, 10, 10)), Win(6)));

    [Fact]
    public void Nothing_to_show_is_an_error_not_a_picture_of_something_else() =>
        Assert.Throws<InvalidOperationException>(() => RunRules.Canvas(RunRules.InPicture(new[] { Win(1, pid: 7), Win(2, minimised: true) }, App, Desktop), IntPtr.Zero, Desktop));

    [Fact]
    public void The_picture_is_around_all_windows_and_never_larger_than_the_desktop()
    {
        var shown = new[] { Win(1, frame: new Rectangle(700, 500, 200, 200)), Win(2) };
        Assert.Equal(new Rectangle(0, 0, 900, 700), RunRules.Canvas(shown, IntPtr.Zero, Desktop));
        Assert.Equal(Desktop, RunRules.Canvas(new[] { Win(1, frame: new Rectangle(-30000, -10, 60000, 30000)) }, IntPtr.Zero, Desktop));
    }

    [Fact]
    public void The_main_windows_frame_is_used_only_while_that_window_shows()
    {
        var shown = new[] { Win(1, frame: new Rectangle(700, 500, 200, 200)), Win(2) };
        Assert.Equal(new Rectangle(0, 0, 800, 600), RunRules.Canvas(shown, 2, Desktop));
        Assert.Throws<InvalidOperationException>(() => RunRules.Canvas(shown, 3, Desktop));
    }

    [Theory]
    [InlineData("offline", null, true)]
    [InlineData("sample", null, true)]
    [InlineData("signup", null, true)]
    [InlineData("BDD", null, true)]
    [InlineData("core", "http://127.0.0.1:4518", true)]
    [InlineData("core", "http://localhost:4518/", true)]
    [InlineData("core", null, false)]   // the app would use the production server
    [InlineData("core", "", false)]
    [InlineData("core", "https://example.com", false)]
    [InlineData("core", "http://127.0.0.1.example.com", false)]
    [InlineData("core", "http://127.0.0.1@example.com", false)]
    [InlineData("core", "file:///C:/x", false)]
    [InlineData("", "http://127.0.0.1:4518", false)]   // no test mode: the PC user's own Notivelo
    [InlineData(null, null, false)]
    public void The_app_is_started_only_on_sample_data_or_a_server_on_this_PC(string? source, string? server, bool ok) =>
        Assert.Equal(ok, RunRules.Refusal(source, server, "C:\\run\\data") is null);

    [Theory]
    [InlineData("offline")]
    [InlineData("core")]
    public void The_app_is_never_started_on_the_PC_users_data_folder(string source) => Assert.NotNull(RunRules.Refusal(source, "http://127.0.0.1:4518", ""));

    // The rule only, without setting the variables: tests run in parallel, and another one would then save settings to the PC user's real folder.
    [Theory]
    [InlineData("core", "C:\\run\\data", "C:\\run\\data")]
    [InlineData("offline", "C:\\run\\data", "C:\\run\\data")]
    [InlineData("core", "", null)]
    [InlineData("", "C:\\run\\data", null)]   // the real app ignores NOTIVELO_DATA_DIR
    [InlineData(null, "C:\\run\\data", null)]
    public void The_app_uses_the_data_folder_it_is_given_in_every_test_mode(string? source, string? dir, string? expected) =>
        Assert.Equal(expected, AppSettings.TestFolderFor(source, dir));
}
