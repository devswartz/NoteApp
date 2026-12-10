using Notivelo.Windows.Data;

namespace Notivelo.Windows.Text;

// left8: the XAML-free rules of the new account and page calls (apple-left6): page settings, the rule-line grid, the confirmation screen's resend,
// feedback, "Export my data" and the page that is in the Trash. Unit tested in Left8RulesTests.

/// <summary>Page colour and rule lines: what the ribbon's menus write (the core's <c>set_page_settings</c>) and the grid the web snaps boxes to (src/editor/canvasGeom.ts, ruleGrid.ts).</summary>
internal static class PageSettingsRules
{
    public static readonly string[] Colours = { "none", "yellow", "green", "blue", "purple", "pink", "grey" };
    public static readonly string[] Lines = { "none", "lines", "grid" };

    /// <summary>One rule-line unit (the web's RULE_UNIT / CSS --rule), in points.</summary>
    public const double RuleUnit = 28;
    /// <summary>A box's text starts this far into a unit (border 1 + padding 6): the lines are drawn that much lower.</summary>
    public const double RuleInset = 7;

    /// <summary>The two arguments of <c>set_page_settings</c> for one ribbon choice (kind "colour" or "rules"); a none leaves that setting alone.
    /// Null when the kind or the value isn't one the core knows: nothing is sent.</summary>
    public static (string? Color, string? Rules)? Patch(string kind, string value)
    {
        var v = (value ?? "").Trim().ToLowerInvariant();
        if (kind == "colour" && Colours.Contains(v)) return (v, null);
        if (kind == "rules" && Lines.Contains(v)) return (null, v);
        return null;
    }

    /// <summary>The kind and value a page's settings show in the ribbon (the checked items).</summary>
    public static string ColourName(PageColour c) => c.ToString().ToLowerInvariant();
    public static string RulesName(RuleLines r) => r.ToString().ToLowerInvariant();

    public static bool Ruled(RuleLines r) => r != RuleLines.None;

    /// <summary>What the page title reports to the UI tests: the settings it shows and whether it can be changed.</summary>
    public static string Readout(PageColour c, RuleLines r, bool trashed, bool canEdit) => $"colour={ColourName(c)};rules={RulesName(r)};trashed={(trashed ? 1 : 0)};edit={(canEdit && !trashed ? 1 : 0)}";

    /// <summary>A y position on the grid: the nearest whole unit, never negative (the web's snapY).</summary>
    public static double SnapY(double y, double unit = RuleUnit) => Math.Max(0, Math.Round(y / unit, MidpointRounding.AwayFromZero) * unit);

    /// <summary>The y a box is drawn and saved at: on the grid with rule lines on, as it is otherwise.</summary>
    public static double BoxY(double y, RuleLines rules) => Ruled(rules) ? SnapY(y) : y;

    /// <summary>Arrow-key nudge of a box on a ruled page: up or down by a whole unit (on the grid).</summary>
    public static double NudgeY(double y, bool up, double unit = RuleUnit) => SnapY(SnapY(y, unit) + (up ? -unit : unit), unit);

    /// <summary>Whether a y is on a whole unit (within half a point, the web's GRID_EPSILON).</summary>
    public static bool OnGrid(double y, double unit = RuleUnit) => PadToUnit(y, unit) == 0;

    /// <summary>Extra space that takes a block's bottom (measured from the text origin) down to the next whole unit (the web's padToUnit).</summary>
    public static double PadToUnit(double bottom, double unit = RuleUnit)
    {
        if (!(unit > 0)) return 0;
        var over = ((bottom % unit) + unit) % unit;
        if (over < 0.5 || unit - over < 0.5) return 0;
        return Math.Round((unit - over) * 100) / 100;
    }

    /// <summary>Why a change can't be written, or null when it can: a trashed page is read-only, a viewer can't edit, and the page must be connected.</summary>
    public static string? Refusal(bool trashed, bool canEdit, bool live) =>
        trashed ? TrashRules.ReadOnlyWords
        : !canEdit ? "You can only view this page."
        : !live ? "The page isn't connected yet. Try again in a moment."
        : null;
}

/// <summary>"Check your email": the Resend button's wait (the server allows one a minute and five an hour) and its words.</summary>
internal static class ResendRules
{
    public const int CooldownSeconds = 60;

    public static string Label(int cooldown, bool sending) => cooldown > 0 ? $"Resend email ({cooldown}s)" : sending ? "Sending…" : "Resend email";

    public static bool Enabled(int cooldown, bool sending) => cooldown <= 0 && !sending;

    public static string Sent(string email) => $"We sent a new link to {email}. Older links no longer work.";

    /// <summary>A refusal with status 429 starts the wait too (the web does the same).</summary>
    public static int CooldownAfterError(int? status) => status == 429 ? CooldownSeconds : 0;
}

/// <summary>"Send feedback": the web's dialog (src/components/shell/FeedbackDialog.tsx) with the server's limits: 1 to 4000 characters, five an hour.</summary>
internal static class FeedbackRules
{
    public const int Max = 4000;
    public const int PerHour = 5;
    public static readonly TimeSpan Window = TimeSpan.FromHours(1);

    public const string Note = "This goes to the Notivelo team along with your name and email, the page you are on, and your app version and device type. We may reply by email.";
    public const string Thanks = "Thanks, your feedback was sent.";

    public static string Counter(string draft) => $"{draft.Length} / {Max}";
    public static bool TooLong(string draft) => draft.Length > Max;
    public static bool CanSend(string draft) => draft.Trim().Length > 0 && !TooLong(draft);

    /// <summary>The words that appear when Send can't go (null when it can).</summary>
    public static string? Problem(string draft) =>
        draft.Trim().Length == 0 ? "Write something first." : TooLong(draft) ? $"Use at most {Max} characters." : null;

    /// <summary>Sends kept from the last hour.</summary>
    public static List<DateTimeOffset> Recent(IEnumerable<DateTimeOffset> sent, DateTimeOffset now) => sent.Where(t => now - t < Window && t <= now).ToList();

    /// <summary>A sentence when five were sent in the last hour (the server would refuse the sixth), else null.</summary>
    public static string? RateProblem(IEnumerable<DateTimeOffset> sent, DateTimeOffset now)
    {
        var recent = Recent(sent, now).OrderBy(t => t).ToList();
        if (recent.Count < PerHour) return null;
        var wait = recent[recent.Count - PerHour] + Window - now;
        var mins = Math.Max(1, (int)Math.Ceiling(wait.TotalMinutes));
        return $"You have sent {PerHour} messages in the last hour. Try again in {mins} {(mins == 1 ? "minute" : "minutes")}.";
    }

    /// <summary>The in-app path the person is on, as the web sends it (<c>location.pathname</c>: no query, no hash); null with no workspace open.</summary>
    public static string? PagePath(string? workspaceId, string view, string? pageId)
    {
        if (string.IsNullOrEmpty(workspaceId)) return null;
        var b = "/w/" + workspaceId;
        return view switch
        {
            "page" when !string.IsNullOrEmpty(pageId) => $"{b}/p/{pageId}",
            "tasks" => $"{b}/tasks/today",
            "calendar" => $"{b}/tasks/calendar",
            "settings" => $"{b}/settings",
            _ => $"{b}/notes",
        };
    }
}

/// <summary>"Export my data" (Settings > Profile): the file name it is saved under and the words for what the server refuses.</summary>
internal static class ExportRules
{
    public const string DefaultName = "notivelo-data.zip";

    public const string Detail = "A .zip with your profile, every page you can open (as Markdown), files you uploaded, your tasks, your comments and your notification settings.";

    /// <summary>The server's suggested name made safe for Windows, always ending in .zip.</summary>
    public static string FileName(string? suggested)
    {
        var n = (suggested ?? "").Trim();
        foreach (var c in Path.GetInvalidFileNameChars()) n = n.Replace(c, '_');
        n = n.Trim().TrimEnd('.');
        if (n.Length == 0) return DefaultName;
        if (n.Length > 120) n = n[..120].TrimEnd();
        return n.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) ? n : n + ".zip";
    }
}

/// <summary>A page that is in the Trash opens read-only (the web's `trashed` page: banner, Restore). Tasks on it stay usable.</summary>
internal static class TrashRules
{
    public const string ReadOnlyWords = "This page is in the Trash. It is read-only until you restore it.";

    /// <summary>The page's text can be changed: not in the Trash, the person may edit it and it isn't locked or ended.</summary>
    public static bool CanEditText(bool trashed, bool canEdit, PageState state) => !trashed && canEdit && state == PageState.Live;

    /// <summary>A task on the page can still be completed, renamed and so on (tasks are their own records).</summary>
    public static bool TasksUsable(bool trashed) => true;

    /// <summary>The toast after Restore ("Restored to X" when its old place was gone).</summary>
    public static string RestoredNote(string? movedTo) => string.IsNullOrEmpty(movedTo) ? "Restored" : "Restored to " + movedTo;
}

/// <summary>What "Resend email" came to: a sentence to show (<see cref="Info"/> or <see cref="Error"/>), the wait to start, and whether the address turned out to be confirmed.</summary>
internal sealed record ResendOutcome(string? Info = null, string? Error = null, int Cooldown = 0, bool Verified = false);
