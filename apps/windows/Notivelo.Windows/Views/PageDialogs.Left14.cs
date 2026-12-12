using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.System;

namespace Notivelo.Windows.Views;

// left14: Reset locked-notes password (Settings > Security > Locked notes > Reset...). The web asks in three small dialogs; here it is one dialog with two steps:
// the sign-in password (the core emails a six-digit code), then the code and the new password. Nothing is unlocked by it.
internal static partial class PageDialogs
{
    public static void LockReset(ShellHost h)
    {
        var o = h.Overlay; var src = h.Source;
        var email = src.Workspace.UserEmail;
        var panel = Named("lockreset-dialog", "Reset locked-notes password");
        OverlayHost.Layer? layer = null;
        var head = Header(o, "Reset locked-notes password", LockResetRules.AskLine(email), () => layer?.Close(), "lockreset-x");
        panel.Children.Add(head);
        var account = Pass("lockreset-account", "Your sign-in password");
        var stepOne = new StackPanel { Spacing = 10 };
        stepOne.Children.Add(Labelled(o, "Your sign-in password", account));
        var code = Field(o, "lockreset-code", "6-digit code");
        var first = Pass("lockreset-new", "New locked-notes password");
        var again = Pass("lockreset-repeat", "Repeat new password");
        var stepTwo = new StackPanel { Spacing = 10, Visibility = Visibility.Collapsed };
        stepTwo.Children.Add(Wrap(Ui.Text(LockResetRules.CodeLine(email), 12.5, Br(o, "TextMuted"), lineHeight: 18)));
        stepTwo.Children.Add(Labelled(o, "6-digit code", code));
        stepTwo.Children.Add(Labelled(o, "New locked-notes password", first));
        stepTwo.Children.Add(Labelled(o, "Repeat new password", again));
        panel.Children.Add(stepOne);
        panel.Children.Add(stepTwo);
        var note = Note(o, "", true, "lockreset-error"); note.Visibility = Visibility.Collapsed;
        panel.Children.Add(note);
        var cancel = Dialogs.Btn(o, "Cancel", false, id: "lockreset-cancel");
        var ok = Dialogs.Btn(o, "Email me a code", true, id: "lockreset-ok");
        panel.Children.Add(Foot(cancel, ok));
        layer = Open(o, 440, panel, 130);
        cancel.Click += (_, _) => layer.Close();

        var step = 1; var busy = false;
        bool Ready() => !busy && (step == 1 ? account.Password.Length > 0
            : LockResetRules.CodeProblem(code.Text) is null && PageToolRules.PasswordProblem(first.Password, again.Password) is null);
        void Refresh() => ok.IsEnabled = Ready();
        void Fail(string text) { note.Text = text; note.Visibility = Visibility.Visible; AutomationProperties_Name(note, text); }
        async void Send()
        {
            if (!Ready()) return;
            busy = true; ok.IsEnabled = false; note.Visibility = Visibility.Collapsed;
            if (step == 1)
            {
                var err = await src.StartLockedReset(account.Password);
                busy = false;
                if (err is not null) { Fail(err); account.Password = ""; Refresh(); return; }
                step = 2;
                stepOne.Visibility = Visibility.Collapsed; stepTwo.Visibility = Visibility.Visible;
                ok.Content = Ui.Text("Reset password", 13.5, Br(o, "TextOnAccent"), 600);
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(ok, "Reset password");
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(ok, "lockreset-finish");
                code.Focus(FocusState.Programmatic);
                Refresh();
                return;
            }
            var done = await src.FinishLockedReset(code.Text, first.Password);
            busy = false;
            if (done is null) { layer!.Close(); h.Toast(LockResetRules.Done); return; }
            Fail(done);
            Refresh();
        }
        account.PasswordChanged += (_, _) => Refresh();
        first.PasswordChanged += (_, _) => Refresh(); again.PasswordChanged += (_, _) => Refresh();
        code.TextChanged += (_, _) => Refresh();
        foreach (var pb in new[] { account, first, again }) pb.KeyDown += (_, e) => { if (e.Key == VirtualKey.Enter) { e.Handled = true; Send(); } };
        code.KeyDown += (_, e) => { if (e.Key == VirtualKey.Enter) { e.Handled = true; Send(); } };
        ok.Click += (_, _) => Send();
        ok.IsEnabled = Ready();
        account.Loaded += (_, _) => account.Focus(FocusState.Programmatic);
    }

    private static void AutomationProperties_Name(UIElement e, string name) => Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(e, name);
}
