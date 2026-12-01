using FlaUI.Core.AutomationElements;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>left14: the locked-notes password reset by an emailed code (Settings > Security). Written, not run, on the dev PC.</summary>
public class Left14LockTests
{
    private static AutomationElement Find(AppHost h, string id, int ms = 30000) =>
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId(id)), "element " + id, ms);

    private static void Retry(Action a)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true)
        {
            try { a(); return; }
            catch (Exception) when (sw.ElapsedMilliseconds < 30000) { Thread.Sleep(200); }
        }
    }

    private static void Press(AppHost h, string id) => Retry(() => { var e = Find(h, id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else { e.Click(); Thread.Sleep(250); } });

    /// <summary>Types into a field once it is there, enabled and really has the keyboard focus (a dialog that has just opened may still be moving focus, which loses or misplaces keys).</summary>
    private static void Fill(AppHost h, string id, string text)
    {
        AppHost.Wait(() =>
        {
            var e = Find(h, id, 5000);
            if (!e.IsEnabled || e.IsOffscreen) return null;
            if (!e.Properties.HasKeyboardFocus.ValueOrDefault) { e.Focus(); Thread.Sleep(100); }
            return e.Properties.HasKeyboardFocus.ValueOrDefault ? "x" : null;
        }, "field " + id + " to have the focus");
        h.Type(text);
    }

    private static string NameOf(AppHost h, string id) => Find(h, id).Properties.Name.ValueOrDefault ?? "";

    private static void OpenSettings(AppHost h, string section)
    {
        Press(h, "rail-account");
        Press(h, "menu-settings");
        Find(h, "settings-root");
        Press(h, "settings-section-" + section);
    }

    [Fact]
    public void The_locked_notes_password_resets_with_the_emailed_code() => AppHost.Run(nameof(The_locked_notes_password_resets_with_the_emailed_code), h =>
    {
        OpenSettings(h, "password");
        Press(h, "settings-locked-password-button");
        Find(h, "lock-dialog");
        Fill(h, "lock-new", "secret1"); Fill(h, "lock-repeat", "secret1");
        AppHost.Wait(() => Find(h, "lock-ok").IsEnabled ? "x" : null, "Set password enabled");
        Press(h, "lock-ok");
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("lock-dialog")) is null ? "x" : null, "the dialog to close");
        Press(h, "settings-locked-reset");
        Find(h, "lockreset-dialog");
        Fill(h, "lockreset-account", "wrong");                       // the sample refuses this sign-in password
        AppHost.Wait(() => Find(h, "lockreset-ok").IsEnabled ? "x" : null, "Email me a code enabled");
        Press(h, "lockreset-ok");
        AppHost.Wait(() => NameOf(h, "lockreset-error").Length > 0 ? "x" : null, "an error for the wrong sign-in password");
        Fill(h, "lockreset-account", "right");
        Press(h, "lockreset-ok");
        Find(h, "lockreset-code");
        Fill(h, "lockreset-code", "123456"); Fill(h, "lockreset-new", "newsecret1"); Fill(h, "lockreset-repeat", "newsecret1");
        AppHost.Wait(() => Find(h, "lockreset-finish").IsEnabled ? "x" : null, "Reset password enabled");
        Press(h, "lockreset-finish");
        AppHost.Wait(() => h.Window.FindFirstDescendant(h.Window.ConditionFactory.ByAutomationId("lockreset-dialog")) is null ? "x" : null, "the dialog to close");
        AppHost.Wait(() => NameOf(h, "settings-locked-status").StartsWith("Locked:") ? "x" : null, "the status to say locked after the reset");
    });
}
