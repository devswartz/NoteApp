using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left21PrintRulesTests
{
    private static readonly DateTime Now = new(2026, 12, 1, 12, 0, 0, DateTimeKind.Utc);

    [Theory]
    [InlineData("notivelo-print-0123abcd.html", true)]
    [InlineData("NOTIVELO-PRINT-0123abcd.HTML", true)]
    [InlineData("notivelo-print-0123abcd.pdf", false)]
    [InlineData("notivelo-crash.log", false)]
    [InlineData("other-notivelo-print-1.html", false)]
    public void Only_print_job_html_files_are_ours(string name, bool ours) => Assert.Equal(ours, PrintTempRules.IsPrintTemp(name));

    [Fact]
    public void A_fresh_job_is_kept_and_an_old_one_is_swept()
    {
        Assert.False(PrintTempRules.IsStale("notivelo-print-a.html", Now.AddMinutes(-1), Now));
        Assert.True(PrintTempRules.IsStale("notivelo-print-a.html", Now.AddMinutes(-5), Now));
        Assert.True(PrintTempRules.IsStale("notivelo-print-a.html", Now.AddDays(-3), Now));
        Assert.False(PrintTempRules.IsStale("report.html", Now.AddDays(-3), Now));
    }
}
