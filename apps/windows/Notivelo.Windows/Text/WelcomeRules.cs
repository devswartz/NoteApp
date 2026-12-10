namespace Notivelo.Windows.Text;

/// <summary>The one-time "Welcome to the new Notivelo" sheet of 2.0 (docs/rewrite/final-release-plan.md §2; Apple: WelcomeGate.swift):
/// shown when the signed-in shell first loads, never again once dismissed (Get started, the close button, Esc, a click outside, or What's new).
/// The test and screenshot modes (NOTIVELO_SOURCE=offline|sample|signup) never show it unless NOTIVELO_WELCOME=1 asks for it.</summary>
public static class WelcomeRules
{
    /// <summary>"What's new": the user guide on the website.</summary>
    public const string WhatsNewUrl = "https://notiveloapp.com/guide/";

    public static bool ShouldShow(string? source, string? force, bool dismissed, bool shownThisRun)
    {
        if (shownThisRun) return false;
        if (force == "1") return true;
        return string.IsNullOrEmpty(source) && !dismissed;
    }
}
