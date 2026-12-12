namespace Notivelo.Windows.Text;

// left14, part 2: notification extras and the locked-notes reset. Unit tested in Left14RulesTests.

/// <summary>A workspace's quiet hours: reminders for it wait until the window ends. HH:mm; a start after the end wraps midnight.</summary>
public sealed record QuietWindow(string WorkspaceId, string Start, string End);

/// <summary>Settings > Notifications: quiet hours per workspace, the calendar feed link and the test notification (the web's NotificationSettingsPanel).</summary>
internal static class NotificationExtrasRules
{
    public const string DefaultStart = "22:00", DefaultEnd = "07:00";

    /// <summary>"Quiet hours" with the workspace's name when there is more than one.</summary>
    public static string QuietTitle(string workspaceName, int workspaceCount) => "Quiet hours" + (workspaceCount > 1 ? " · " + workspaceName : "");

    public static QuietWindow? Find(IEnumerable<QuietWindow> list, string workspaceId) => list.FirstOrDefault(q => q.WorkspaceId == workspaceId);

    /// <summary>The list with this window set (replacing the workspace's old one).</summary>
    public static IReadOnlyList<QuietWindow> With(IEnumerable<QuietWindow> list, QuietWindow w) => list.Where(q => q.WorkspaceId != w.WorkspaceId).Append(w).ToList();

    public static IReadOnlyList<QuietWindow> Without(IEnumerable<QuietWindow> list, string workspaceId) => list.Where(q => q.WorkspaceId != workspaceId).ToList();

    /// <summary>What the Calendar feed row says: the new link (shown once), "On" with how to see it again, or what the feed is for.</summary>
    public static string FeedHint(bool enabled, bool showingLink) =>
        showingLink ? "Copy this private link into Apple or Google Calendar (“subscribe by URL”). It is shown only now; anyone with it can see your dated tasks."
        : enabled ? "On. Reset the link to see it again (the old one stops working)."
        : "Subscribe to your tasks with due dates from any calendar app";

    /// <summary>The link a calendar app subscribes to: the same address with the webcal scheme.</summary>
    public static string WebcalUrl(string url) => System.Text.RegularExpressions.Regex.Replace(url, "^https?:", "webcal:");

    /// <summary>The line after "Send a test notification" (the web's words).</summary>
    public static string TestResult(uint sent) =>
        sent > 0 ? $"Test sent to {sent} destination{(sent == 1 ? "" : "s")}" : "Nothing to send to — enable push or email first";
}

/// <summary>Reset the locked-notes password with the sign-in password and an emailed code (the web's LockedNotes reset): the steps in one dialog.</summary>
internal static class LockResetRules
{
    public static string AskLine(string email) => $"We’ll email a code to {email}. Resetting sets a new password; it doesn’t unlock anything by itself.";
    public static string CodeLine(string email) => $"Sent to {email}. It works for 15 minutes.";
    public const string Done = "Locked-notes password reset. Unlock with the new one.";
    public const string SettingsLine = "Reset with your sign-in password and a code sent to your email. Your locked pages stay locked.";

    /// <summary>The emailed code is six digits (spaces are forgiven); null when it is fine.</summary>
    public static string? CodeProblem(string code) => Clean(code).Length == 6 && Clean(code).All(char.IsAsciiDigit) ? null : "Enter the 6-digit code from the email.";

    public static string Clean(string code) => new string((code ?? "").Where(c => !char.IsWhiteSpace(c)).ToArray());
}
