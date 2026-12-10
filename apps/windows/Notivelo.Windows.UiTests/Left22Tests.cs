using Xunit;

namespace Notivelo.Windows.UiTests;

/// <summary>The left22 spellcheck (PARITY 125) on the offline sample: misspelled words in the editable box are counted in the box's ItemStatus (<c>spell=N</c>, or <c>spell=off</c>
/// when Windows has no checker for the language). Written, not run, on the dev PC: they run on the CI runner only.</summary>
public class Left22Tests
{
    [Fact]
    public void A_misspelled_word_is_counted_in_the_readout()
    {
        using var h = AppHost.Launch();
        try
        {
            h.A.Focus();
            h.Type("Thsi is wrng ");
            h.A.WaitFor(s => s.Text.Contains("Thsi is wrng"), "the typed text");
            var spell = "";
            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 10000)
            {
                try { spell = h.A.Media("spell"); } catch (Exception) { }
                if (spell == "off" || (int.TryParse(spell, out var n) && n >= 1)) break;
                Thread.Sleep(150);
            }
            if (spell == "off") return;   // no dictionary for the language on this machine
            Assert.True(int.TryParse(spell, out var marked) && marked >= 1, "spell readout was \"" + spell + "\" status: " + h.A.Status);
        }
        catch { h.Shot(nameof(A_misspelled_word_is_counted_in_the_readout)); throw; }
    }
}
