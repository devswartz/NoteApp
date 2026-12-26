using Xunit;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Tests;

/// <summary>The arrow keys leave a task line's title field for the text above or below, as the web's TaskRef.tsx onKeyDown and its
/// shownSelection do (parity gap 8).</summary>
public class TitleArrowRulesTests
{
    [Theory]
    [InlineData("ArrowUp", 2, 0, 5, -1)]
    [InlineData("ArrowDown", 2, 0, 5, 1)]
    [InlineData("ArrowLeft", 0, 0, 5, -1)]
    [InlineData("ArrowLeft", 1, 0, 5, 0)]      // inside the title: the field's
    [InlineData("ArrowLeft", 0, 3, 5, 0)]      // a selection from the start collapses first
    [InlineData("ArrowRight", 5, 0, 5, 1)]
    [InlineData("ArrowRight", 4, 0, 5, 0)]
    [InlineData("ArrowRight", 0, 0, 0, 1)]     // an empty title: both ends
    [InlineData("Home", 0, 0, 5, 0)]
    public void An_arrow_leaves_the_title_only_as_the_web_does(string key, int start, int length, int text, int way) =>
        Assert.Equal(way, TitleKeyRules.ArrowLeaves(key, start, length, text));

    // "above" (0..5), the task's title line (6), its note "note" (8..12), a second task (13), "below" (15..20)
    private static readonly TitleLine[] Box =
    {
        new(0, 5, true, false), new(6, 1, false, false), new(8, 4, true, false), new(13, 1, false, false), new(15, 5, true, false),
    };

    [Fact]
    public void Down_goes_to_the_start_of_the_first_note_line_and_up_to_the_end_of_the_text_above()
    {
        Assert.Equal(8, TitleKeyRules.ArrowCaret(Box, 1, down: true));
        Assert.Equal(5, TitleKeyRules.ArrowCaret(Box, 1, down: false));
    }

    [Fact]
    public void Task_lines_and_hidden_lines_are_passed_over()
    {
        var box = Box.ToArray();
        box[2] = box[2] with { Hidden = true };
        Assert.Equal(15, TitleKeyRules.ArrowCaret(box, 1, down: true));      // past the hidden note and the second task's title line
        Assert.Equal(12, TitleKeyRules.ArrowCaret(Box, 3, down: false));     // up from the second task: the end of the first one's note
    }

    [Fact]
    public void With_no_text_that_way_the_caret_goes_the_other_way_and_nowhere_in_a_box_of_tasks_only()
    {
        var first = new TitleLine[] { new(0, 1, false, false), new(2, 4, true, false) };
        Assert.Equal(2, TitleKeyRules.ArrowCaret(first, 0, down: false));
        var last = new TitleLine[] { new(0, 4, true, false), new(5, 1, false, false) };
        Assert.Equal(4, TitleKeyRules.ArrowCaret(last, 1, down: true));
        Assert.Null(TitleKeyRules.ArrowCaret(new TitleLine[] { new(0, 1, false, false), new(2, 1, false, false) }, 0, down: true));
    }
}
