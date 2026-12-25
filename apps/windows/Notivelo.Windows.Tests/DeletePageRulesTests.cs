using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

public class DeletePageRulesTests
{
    // the catalog's English (apps/i18n/en.json, deletePage.*)
    private static readonly DeletePageRules.Words W = new("1 open task", n => $"{n} open tasks", "1 task", n => $"{n} tasks",
        "Moved to Trash.", d => $"Moved to Trash {d}.", t => $"with its {t}", t => $"{t} kept in your task list");

    [Fact]
    public void The_count_is_singular_for_one()
    {
        Assert.Equal("1 open task", DeletePageRules.Count(1, W.OpenTaskOne, W.OpenTasks));
        Assert.Equal("2 open tasks", DeletePageRules.Count(2, W.OpenTaskOne, W.OpenTasks));
    }

    [Fact]
    public void The_toast_says_what_went_and_what_stayed_as_the_web_does()
    {
        Assert.Equal("Moved to Trash.", DeletePageRules.Toast(0, 0, W));
        Assert.Equal("Moved to Trash with its 3 tasks.", DeletePageRules.Toast(3, 0, W));
        Assert.Equal("Moved to Trash 2 open tasks kept in your task list.", DeletePageRules.Toast(0, 2, W));
        Assert.Equal("Moved to Trash with its 1 task; 1 open task kept in your task list.", DeletePageRules.Toast(1, 1, W));
    }
}
