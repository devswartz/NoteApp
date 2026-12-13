using FlaUI.Core.AutomationElements;
using FlaUI.Core.Capturing;
using System.Drawing;
using System.Runtime.InteropServices;
using Xunit;
using static FlaUI.Core.WindowsAPI.VirtualKeyShort;

namespace Notivelo.Windows.UiTests;

/// <summary>Screenshots of every screen for the look comparison (artifact windows-look-screenshots): the offline sample data, the app window (client 1180x820 under the title bar), once per theme.
/// Files are <c>screen-theme.png</c> in LOOK_SHOTS. Never fails: a screen that can't be opened is logged to look-log.txt and skipped.</summary>
public class LookShots
{
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out Rect rect, int size);
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }

    private static string Dir => Environment.GetEnvironmentVariable("LOOK_SHOTS") is { Length: > 0 } d ? d : Path.Combine(Path.GetTempPath(), "look-shots");

    private static void Log(string line)
    {
        try { Directory.CreateDirectory(Dir); File.AppendAllText(Path.Combine(Dir, "look-log.txt"), line + Environment.NewLine); } catch { }
    }

    [Fact] public void Light() => Run("light");
    [Fact] public void Hybrid() => Run("hybrid");

    /// <summary>The signed-out screens (no server: NOTIVELO_SOURCE=signup): sign in, create account (empty form, then a problem shown), check your email.</summary>
    [Fact]
    public void Auth()
    {
        AppHost host;
        try { host = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_SOURCE"] = "signup" }, 1196, 859); }
        catch (Exception e) { Log($"[auth] launch failed: {e.Message}"); return; }
        using var h = host;
        var w = h.Window;
        AutomationElement? Find(string id, int ms = 8000)
        {
            try { return AppHost.Wait(() => w.FindFirstDescendant(w.ConditionFactory.ByAutomationId(id)), id, ms); } catch (TimeoutException) { return null; }
        }
        void Invoke(string id) { var e = Find(id) ?? throw new InvalidOperationException("no element " + id); if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else e.Click(); }
        void Snap(string name)
        {
            Thread.Sleep(600);
            try
            {
                Directory.CreateDirectory(Dir);
                var file = Path.Combine(Dir, $"{name}-dark.png");
                if (DwmGetWindowAttribute(w.Properties.NativeWindowHandle.Value, 9, out var fr, Marshal.SizeOf<Rect>()) == 0 && fr.Right > fr.Left)
                    Capture.Rectangle(new Rectangle(fr.Left, fr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top)).ToFile(file);
                else Capture.Element(w).ToFile(file);
            }
            catch (Exception e) { Log($"[auth] {name}: capture failed: {e.Message}"); }
        }
        try
        {
            Find("signin"); Snap("sign-in");
            Invoke("signin-toggle-mode"); Find("signup"); Snap("sign-up");
            Invoke("signin-submit"); Find("signin-error"); Snap("sign-up-problem");
            Find("signup-name")!.AsTextBox().Text = "Demo User"; Find("signin-email")!.AsTextBox().Text = "demo@example.com"; Find("signin-password")!.Focus(); h.Type("correct horse");
            Invoke("signin-submit"); Find("check-email"); Snap("check-email");
        }
        catch (Exception e) { Log($"[auth] {e.GetType().Name}: {e.Message}"); }
    }

    /// <summary>Narrow windows: the sample's "Workspace Discussion" page (a column of wide boxes, NOTIVELO_SAMPLE_PAGE=narrow) with View > Full width on, at 1180 wide
    /// (narrow-wide) and then 640 wide (narrow-narrow), where the wide boxes wrap taller and the ones under them are drawn pushed down instead of overlapping.</summary>
    [Fact]
    public void NarrowWindow()
    {
        AppHost host;
        try { host = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_SOURCE"] = "sample", ["NOTIVELO_SAMPLE_PAGE"] = "narrow", ["NOTIVELO_THEME"] = "light" }, 1196, 859); }
        catch (Exception e) { Log($"[narrow] launch failed: {e.Message}"); return; }
        using var h = host;
        var w = h.Window;
        void Snap(string name)
        {
            Thread.Sleep(1200);
            try
            {
                Directory.CreateDirectory(Dir);
                var file = Path.Combine(Dir, $"{name}-light.png");
                if (DwmGetWindowAttribute(w.Properties.NativeWindowHandle.Value, 9, out var fr, Marshal.SizeOf<Rect>()) == 0 && fr.Right > fr.Left)
                    Capture.Rectangle(new Rectangle(fr.Left, fr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top)).ToFile(file);
                else Capture.Element(w).ToFile(file);
            }
            catch (Exception e) { Log($"[narrow] {name}: capture failed: {e.Message}"); }
        }
        var on = false;
        try
        {
            var fw = AppHost.Wait(() => w.FindFirstDescendant(w.ConditionFactory.ByAutomationId("ribbon-full-width")), "ribbon-full-width", 15000);
            if (fw.Patterns.Invoke.IsSupported) fw.Patterns.Invoke.Pattern.Invoke(); else fw.Click();
            on = true;
            Snap("narrow-wide");
            w.Patterns.Transform.Pattern.Resize(640, 859);
            Snap("narrow-narrow");
        }
        catch (Exception e) { Log($"[narrow] {e.GetType().Name}: {e.Message}"); }
        // Full width back off (sample mode keeps settings on disk)
        if (on) try { w.Patterns.Transform.Pattern.Resize(1196, 859); Thread.Sleep(400); var fw = w.FindFirstDescendant(w.ConditionFactory.ByAutomationId("ribbon-full-width")); if (fw?.Patterns.Invoke.IsSupported == true) fw.Patterns.Invoke.Pattern.Invoke(); else fw?.Click(); Thread.Sleep(400); } catch { }
    }

    /// <summary>The offline pill: the sample reports a lost connection from the start (NOTIVELO_FORCE_OFFLINE), so the page's top bar says Offline and the pill shows at the bottom.</summary>
    [Fact]
    public void OfflinePill()
    {
        AppHost host;
        try { host = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_FORCE_OFFLINE"] = "1", ["NOTIVELO_THEME"] = "hybrid" }, 1196, 859); }
        catch (Exception e) { Log($"[offline] launch failed: {e.Message}"); return; }
        using var h = host;
        var w = h.Window;
        try
        {
            AppHost.Wait(() => w.FindFirstDescendant(w.ConditionFactory.ByAutomationId("offline-pill")), "offline-pill", 8000);
            Thread.Sleep(600);
            Directory.CreateDirectory(Dir);
            var file = Path.Combine(Dir, "offline-pill-hybrid.png");
            if (DwmGetWindowAttribute(w.Properties.NativeWindowHandle.Value, 9, out var fr, Marshal.SizeOf<Rect>()) == 0 && fr.Right > fr.Left)
                Capture.Rectangle(new Rectangle(fr.Left, fr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top)).ToFile(file);
            else Capture.Element(w).ToFile(file);
        }
        catch (Exception e) { Log($"[offline] {e.GetType().Name}: {e.Message}"); }
    }

    /// <summary>Catch up's merged return toast (the sample shows it with NOTIVELO_SAMPLE_RETURN=1): "2 mentions · 14 changes in 2 notebooks" with Open and Don't show again.</summary>
    [Fact]
    public void ReturnToast()
    {
        AppHost host;
        try { host = AppHost.Launch(new Dictionary<string, string> { ["NOTIVELO_SAMPLE_RETURN"] = "1", ["NOTIVELO_THEME"] = "hybrid" }, 1196, 859); }
        catch (Exception e) { Log($"[return] launch failed: {e.Message}"); return; }
        using var h = host;
        var w = h.Window;
        try
        {
            AppHost.Wait(() => w.FindFirstDescendant(w.ConditionFactory.ByAutomationId("toast-action-2")), "toast-action-2", 15000);
            Thread.Sleep(600);
            Directory.CreateDirectory(Dir);
            var file = Path.Combine(Dir, "catchup-return-toast-hybrid.png");
            if (DwmGetWindowAttribute(w.Properties.NativeWindowHandle.Value, 9, out var fr, Marshal.SizeOf<Rect>()) == 0 && fr.Right > fr.Left)
                Capture.Rectangle(new Rectangle(fr.Left, fr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top)).ToFile(file);
            else Capture.Element(w).ToFile(file);
        }
        catch (Exception e) { Log($"[return] {e.GetType().Name}: {e.Message}"); }
    }

    private static void Run(string theme)
    {
        AppHost host;
        // the open dialog is replaced by these files in the offline test mode: a picture and a document (the media step picks both)
        var pick = new Dictionary<string, string> { ["NOTIVELO_THEME"] = theme };
        try { foreach (var kv in TestMedia.Pick(TestMedia.WritePng("Team offsite.png", 320, 180), TestMedia.WriteFile("Quarterly report.pdf", 1_258_291))) pick[kv.Key] = kv.Value; } catch { }
        // NV_SHOT_CLIENT_W / NV_SHOT_CLIENT_H: the client size (default 1180x820); the Store-screenshots job sets 1920x1000 (window shown at x = -8: the 8 px invisible border is off screen)
        static int Env(string k, int d) => int.TryParse(Environment.GetEnvironmentVariable(k), out var v) && v > 0 ? v : d;
        var cw = Env("NV_SHOT_CLIENT_W", 1180); var ch = Env("NV_SHOT_CLIENT_H", 820);
        if (cw != 1180 || ch != 820) pick["NV_SHOT_X"] = "-8";
        try { host = AppHost.Launch(pick, cw + 16, ch + 39); }   // outer size: the visible frame is then 1180 wide and 851 high (31 of it the title bar, so the client is 1180x820)
        catch (Exception e) { Log($"[{theme}] launch failed: {e.Message}"); return; }
        using var h = host;
        var w = h.Window;

        AutomationElement? Find(string id, int ms = 6000)
        {
            try { return AppHost.Wait(() => w.FindFirstDescendant(w.ConditionFactory.ByAutomationId(id)), id, ms); } catch (TimeoutException) { return null; }
        }
        bool Exists(string id) => w.FindFirstDescendant(w.ConditionFactory.ByAutomationId(id)) is not null;
        void Invoke(string id)
        {
            var e = Find(id) ?? throw new InvalidOperationException("no element " + id);
            if (e.Patterns.Invoke.IsSupported) e.Patterns.Invoke.Pattern.Invoke(); else e.Click();
        }
        void Settle(int ms = 500) => Thread.Sleep(ms);
        void Snap(string name)
        {
            Settle();
            try
            {
                Directory.CreateDirectory(Dir);
                // the visible frame only (DWM extended bounds), not the invisible resize border that GetWindowRect adds
                var file = Path.Combine(Dir, $"{name}-{theme}.png");
                if (DwmGetWindowAttribute(w.Properties.NativeWindowHandle.Value, 9, out var fr, Marshal.SizeOf<Rect>()) == 0 && fr.Right > fr.Left)
                    Capture.Rectangle(new Rectangle(fr.Left, fr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top)).ToFile(file);
                else Capture.Element(w).ToFile(file);
            }
            catch (Exception e) { Log($"[{theme}] {name}: capture failed: {e.Message}"); }
        }
        // back to the Notes view with nothing open on top
        void Reset()
        {
            for (var i = 0; i < 2; i++)
            {
                try { h.Press(ESCAPE); } catch { }
                Settle(200);
            }
            try
            {
                var r = w.BoundingRectangle;       // a click on the scrim at the window's bottom right closes what Escape didn't
                if (Exists("menu-account") || Exists("menu-workspace") || Exists("menu-section") || Exists("menu-notebook-picker") || Exists("prompt-input")
                    || Exists("search-input") || Exists("quickadd-card") || Exists("task-sheet") || Exists("trash-dialog") || Exists("confirm-ok")
                    || Exists("version-dialog") || Exists("members-dialog") || Exists("join-dialog") || Exists("share-dialog") || Exists("icon-picker") || Exists("lock-dialog") || Exists("menu-page") || Exists("shortcuts-sheet") || Exists("notebook-share-dialog") || Exists("menu-notebook") || Exists("inbox-popover") || Exists("feedback-dialog") || Exists("delete-account-dialog") || Exists("menu-priority") || Exists("menu-saved-views") || Exists("menu-view") || Exists("menu-block") || Exists("menu-outline") || Exists("bulk-date-menu") || Exists("menu-pick-due") || Exists("menu-pick-tags") || Exists("menu-pick-priority") || Exists("menu-pick-assignee") || Exists("bulk-more-menu") || Exists("menu-follow"))
                    FlaUI.Core.Input.Mouse.Click(new System.Drawing.Point((int)r.Right - 12, (int)r.Bottom - 12));
            }
            catch { }
            try { Find("rail-notes", 3000)?.Click(); } catch { }
            Settle(300);
        }
        // What is on screen when a step can't find its box or screen: the ids that explain it, written to look-log.txt
        string Diag()
        {
            try
            {
                var all = w.FindAllDescendants().Select(e => { try { return e.AutomationId; } catch { return ""; } }).Where(i => i.Length > 0).Distinct().ToList();
                var boxes = all.Where(i => i.Contains("box")).Take(30);
                var other = all.Where(i => i == "locked-page" || i == "settings-root" || i == "lock-dialog" || i.StartsWith("menu-") || i.EndsWith("-dialog")).Take(15);
                return $"{all.Count} elements; boxes: {string.Join(",", boxes)}; other: {string.Join(",", other)}";
            }
            catch (Exception e) { return "diag failed: " + e.Message; }
        }
        // Box a and box b are on the sample's "UI test" page, which is the page the app starts on and is NOT in the page tree: once another page is opened there is no way
        // back to it. So every step that needs the boxes runs before the first page is opened (see the order below); this only says what is on screen when they are missing.
        void OpenCanvas()
        {
            if (Exists("box-box-a")) return;
            throw new InvalidOperationException("box a and b are not on screen (a page was opened before this step); on screen: " + Diag());
        }
        // LOOK_STEPS (comma-separated step names): only those steps, for a quick local look at a few screens
        var only = Environment.GetEnvironmentVariable("LOOK_STEPS") is { Length: > 0 } ls ? ls.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries) : null;
        void Step(string name, Action body, bool canvas = false)
        {
            if (only is not null && !only.Contains(name)) return;
            try { if (canvas) OpenCanvas(); body(); }
            catch (Exception e) { Log($"[{theme}] {name}: {e.GetType().Name}: {e.Message}"); }
            try { Reset(); } catch (Exception e) { Log($"[{theme}] {name}: reset: {e.Message}"); }
        }
        // Settings on a section, waiting for the section's nav row (the view can be a moment behind its root). null opens Profile.
        void WsList() { Invoke("rail-account"); Find("menu-account"); Invoke("menu-workspaces"); Find("workspaces-list"); Settle(700); }
        void WsTab(string key) { WsList(); Invoke("ws-open-workspace"); Find("ws-back"); Invoke("ws-tab-" + key[3..]); Settle(900); }
        void OpenSettings(string? section, bool workspaceMenu = false)
        {
            // unified workspaces: a workspace's tabs are reached through Settings › Workspaces › the workspace (no workspace button on the rail)
            if (workspaceMenu || (section?.StartsWith("ws-") ?? false)) { WsTab(section ?? "ws-general"); return; }
            Invoke("rail-account"); Find("menu-account"); Invoke("menu-settings");
            Find("settings-root");
            var key = section ?? "profile";
            if (Find("settings-section-" + key, 8000) is null) throw new InvalidOperationException("no settings section " + key + "; on screen: " + Diag());
            Invoke("settings-section-" + key); Settle(900);
        }

        // Order matters: box a and b are on the start page only (see Diag / OpenCanvas); the first page row opened ends their shots.
        Step("canvas-unfocused", () => { _ = h.A.State; Snap("canvas-unfocused"); });
        Step("canvas-focused", () => { h.A.Focus(); h.Type("Meeting notes"); Snap("canvas-focused"); });
        Step("box-selected", () =>   // box b selected as a whole (Esc inside it): accent frame, move bar and width handle
        {
            h.B.Focus(); h.Press(ESCAPE); Settle(500); Snap("box-selected");
            var r = h.B.Bounds; FlaUI.Core.Input.Mouse.RightClick(new System.Drawing.Point(r.Left + 120, r.Top - 4));
            Find("menu-box"); Settle(400); Snap("box-menu");
        }, canvas: true);
        Step("remote-caret", () => { h.B.WaitMedia("remote", v => v.StartsWith("Sample Viewer@"), "the sample viewer's caret"); Settle(500); Snap("remote-caret"); }, canvas: true);   // a coloured caret with a name flag in box b
        Step("table", () =>   // a table inserted by the ribbon's Table button into box b, a row added; undone after the shot so the shots after it see the same page
        {
            h.B.Focus(); Invoke("ribbon-table"); h.B.WaitMedia("tables", v => v == "3x3", "a 3x3 table"); Invoke("ribbon-add-row"); h.B.WaitMedia("tables", v => v == "4x3", "a fourth row"); Settle(700); Snap("table");
            Invoke("ribbon-table-tools"); Find("table-delete-table"); Settle(400); Snap("table-menu");
            // removed again from the open Table tools menu, not by Undo (Ctrl+Z here took a box out of the page for every later step)
            Invoke("table-delete-table"); Settle(500);
        }, canvas: true);
        Step("table-merged", () =>   // a table with two header cells merged (the caret's cell with its right neighbour), undone after the shot
        {
            h.B.Focus(); Invoke("ribbon-table"); h.B.WaitMedia("tables", v => v == "3x3", "a 3x3 table"); Invoke("ribbon-table-tools"); Invoke("table-merge-cells");
            h.B.WaitMedia("merged", v => v == "1", "a merged cell"); Settle(700); Snap("table-merged");
            Invoke("ribbon-table-tools"); Invoke("table-delete-table"); Settle(500);
        }, canvas: true);
        Step("rule-grid", () =>   // left16: the rule-line grid on the canvas page, text on the 28 pt lines (opens the canvas page first)
        {
            Invoke("ribbon-rule-lines"); Invoke("rule-lines-grid"); Settle(900); Snap("rule-grid");
            Invoke("ribbon-rule-lines"); Invoke("rule-lines-lines"); Settle(900); Snap("rule-lines");
            Invoke("ribbon-rule-lines"); Invoke("rule-lines-none"); Settle(300);
        }, canvas: true);
        Step("full-width", () =>   // left17: View > Full width on (the ribbon's View group): the wide box runs to the window's right edge; off again after the shot
        {
            Invoke("ribbon-full-width"); Settle(900); Snap("full-width");
            Invoke("ribbon-full-width"); Settle(300);
        }, canvas: true);
        Step("code-language", () =>   // left16: a code block in box a with the language menu open (the web's .code-lang select)
        {
            h.A.Focus(); h.Chord(CONTROL, END); h.Press(ENTER); h.Type("``` "); h.Type("let x = 1;");
            AppHost.Wait(() => h.A.State.Block == "codeBlock" ? "x" : null, "a code block");
            var r = h.A.Bounds; var scale = r.Width / 420.0;
            h.A.WaitMedia("codelangpt", v => v.Contains(','), "the language label's place"); var pt = h.A.Media("codelangpt").Split(',');   // the label sits in the code block's header, not at the box's bottom
            FlaUI.Core.Input.Mouse.Click(new System.Drawing.Point((int)(r.Left + int.Parse(pt[0]) * scale), (int)(r.Top + int.Parse(pt[1]) * scale))); Settle(400);
            try { Find("code-lang-rust", 2000); Snap("code-language-menu"); Invoke("code-lang-rust"); } catch (Exception) { }
            Settle(500); Snap("code-language");
            h.A.Focus(); h.Chord(CONTROL, END); for (var i = 0; i < 16; i++) { h.Press(BACK); Settle(40); }   // the code block removed again (by keys, not Undo)
        }, canvas: true);
        Step("page-media", () =>   // a picture and a file card in the second box (the picker hook returns both), the picture selected with its handles
        {
            h.B.Focus(); Invoke("ribbon-picture"); h.B.WaitMedia("images", v => v == "loaded", "the picture drawn"); h.B.WaitMedia("files", v => v.Length > 0, "the file card"); Settle(600);
            var r = h.B.Bounds; FlaUI.Core.Input.Mouse.Click(new System.Drawing.Point(r.Left + 80, r.Top + 80)); Settle(500);
            Snap("page-media");
        });
        Step("outline", () =>   // headings in box a, the list open under the ribbon's Outline button
        {
            h.A.Focus(); h.Press(ENTER); Invoke("ribbon-block-type"); Invoke("block-heading-1"); h.Type("Agenda"); h.Press(ENTER); h.Type("Short notes on the agenda"); h.Press(ENTER);
            Invoke("ribbon-block-type"); Invoke("block-heading-2"); h.Type("Decisions"); h.Press(ENTER);
            Invoke("ribbon-block-type"); Invoke("block-heading-2"); h.Type("Next steps"); Settle(700);
            Invoke("ribbon-outline"); Find("menu-outline"); Settle(400); Snap("outline");
        });
        Step("block-menu", () => { h.A.Focus(); Settle(400); Invoke("block-handle"); Find("menu-block"); Settle(400); Snap("block-menu"); });
        Step("picks", () =>   // two lines picked with the keyboard way to Ctrl-click (Ctrl+Shift+Space on the caret line, then Up and again): the accent 28 % band
        {
            h.A.Focus(); h.Chord(CONTROL, END); Settle(200); h.Chord(CONTROL, SHIFT, SPACE); h.Press(UP); h.Chord(CONTROL, SHIFT, SPACE); Settle(500); Snap("picks");
            h.Press(ESCAPE); Settle(200);
        });
        Step("block-drop", () =>   // the drop line is reachable by pointer only, so this shoots the result of the block menu: the last block moved to the box below; undone after the shot
        {
            h.A.Focus(); h.Chord(CONTROL, END); Settle(300); Invoke("block-handle"); Find("menu-block"); Invoke("block-menu-next-box"); Settle(700); Snap("block-drop");
            h.A.Focus(); for (var i = 0; i < 2; i++) { h.Chord(CONTROL, KEY_Z); Settle(150); }
        });
        Step("backlinks", () => { Invoke("page-links-button"); Find("backlink-canvas"); Settle(700); Snap("backlinks"); try { Invoke("page-tasks-close"); } catch (Exception) { } });
        Step("page-canvas", () => { Invoke("page-row-canvas"); Settle(900); Snap("page-canvas"); });
        Step("page-ink", () => { Invoke("page-row-settings-ink"); Settle(900); Snap("page-ink"); });
        Step("ink-toolbar", () =>   // the pen row open over the ink page (pen chosen: colours and widths show)
        {
            Invoke("page-row-settings-ink"); Settle(900); Invoke("ribbon-draw"); Find("ink-tool-pen"); Settle(700); Snap("ink-toolbar");
            try { Invoke("ink-close"); } catch (Exception) { }
        });
        Step("workspaces-list", () => { WsList(); Snap("workspaces-list"); });
        Step("notebook-picker", () => { Invoke("notebook-picker"); Find("menu-notebook-picker"); Snap("notebook-picker"); });
        Step("account-menu", () => { Invoke("rail-account"); Find("menu-account"); Snap("account-menu"); });
        Step("section-menu", () => { Invoke("section-more-corpus"); Find("menu-section"); Snap("section-menu"); });   // with the colour row
        Step("template-picker", () => { Invoke("section-more-empty"); Find("menu-section"); Invoke("menu-new-from-template"); Find("template-meeting-notes"); Settle(700); Snap("template-picker"); });
        Step("workspace-settings", () => { OpenSettings("ws-general", true); Snap("workspace-settings"); });
        Step("workspace-teams", () => { OpenSettings("ws-teams", true); Find("team-row-staff"); Settle(700); Snap("workspace-teams"); });
        Step("workspace-tags", () => { OpenSettings("ws-tags", true); Find("tag-row-launch"); Settle(700); Snap("workspace-tags"); });
        Step("activity", () => { WsTab("ws-people"); Invoke("ws-activity-btn"); Find("activity-list"); Settle(900); Snap("activity"); });
        Step("presence-list", () => { Invoke("page-presence"); Find("menu-presence"); Find("presence-sample-viewer"); Settle(500); Snap("presence-list"); });
        Step("notebook-menu", () => { Invoke("notebook-more"); Find("menu-notebook"); Snap("notebook-menu"); });
        Step("shortcut-sheet", () => { Invoke("rail-account"); Find("menu-account"); Invoke("menu-shortcuts"); Find("shortcuts-sheet"); Settle(500); Snap("shortcut-sheet"); });
        Step("notebook-share", () =>
        {
            Invoke("notebook-more"); Invoke("menu-notebook-share"); Find("notebook-share-dialog");
            Find("nbshare-everyone"); Find("nbshare-input")!.AsTextBox().Text = "Sam"; Invoke("nbshare-suggest-u2"); Find("nbshare-user-u2"); Settle(700); Snap("notebook-share");
        });
        Step("quick-add", () => {   // the Add task row is in the Tasks panel
            Find("rail-tasks")!.Click(); Settle(700); Invoke("sidebar-add-task"); Find("quickadd-card"); Snap("quick-add"); });
        Step("search-palette", () =>
        {
            Invoke("rail-search"); Find("search-input")!.AsTextBox().Text = "launch"; Settle(900); Snap("search-palette");
        });
        Step("task-sheet", () =>
        {
            Invoke("rail-search"); Find("search-input")!.AsTextBox().Text = "launch"; Settle(900);
            Invoke("search-result-task-t-launch"); Find("task-sheet"); Snap("task-sheet");
        });
        Step("task-sheet-full", () =>   // every field of the sheet filled: due, repeat, tags, a reminder and a subtask (page-tasks-panel is the page's task panel)
        {
            Invoke("rail-search"); Find("search-input")!.AsTextBox().Text = "launch"; Settle(900);
            Invoke("search-result-task-t-launch"); Find("task-sheet");
            Invoke("task-sheet-due"); Invoke("pick-due-tomorrow"); Settle(300);
            Invoke("task-sheet-repeat"); Invoke("pick-repeat-2"); Settle(300);
            Invoke("task-sheet-tags"); Invoke("pick-tag-launch"); h.Press(ESCAPE); Settle(300);
            Invoke("task-sheet-add-reminder"); Invoke("pick-reminder-60"); Settle(300);
            var sub = Find("task-sheet-subtask-input")!; sub.AsTextBox().Text = "Draft the announcement"; sub.Focus(); h.Press(ENTER); Settle(500);
            Snap("task-sheet-full");
        });
        Step("assignee-menu", () =>   // grouped by team (left11)
        {
            Invoke("rail-search"); Find("search-input")!.AsTextBox().Text = "launch"; Settle(900);
            Invoke("search-result-task-t-launch"); Find("task-sheet"); Invoke("task-sheet-assignee"); Find("pick-assignee-group-staff"); Settle(300); Snap("assignee-menu");
        });
        Step("custom-repeat", () =>
        {
            Invoke("rail-search"); Find("search-input")!.AsTextBox().Text = "launch"; Settle(900);
            Invoke("search-result-task-t-launch"); Find("task-sheet"); Invoke("task-sheet-repeat"); Settle(300); Snap("repeat-menu");
            Invoke("pick-repeat-custom"); Find("custom-summary"); Invoke("custom-unit-month"); Settle(300); Snap("custom-repeat");
        });
        Step("from-the-note", () =>
        {
            Invoke("rail-search"); Find("search-input")!.AsTextBox().Text = "checking off"; Settle(900);
            Invoke("search-result-task-t-welcome"); Find("task-sheet-from-note"); Settle(300); Snap("from-the-note");
        });
        Step("new-notebook-dialog", () => { Invoke("notebook-picker"); Invoke("new-notebook"); Find("nb-template-personal"); Invoke("nb-template-personal"); Settle(300); Snap("new-notebook"); });
        Step("page-tasks-panel", () =>
        {
            Invoke("page-row-tasks"); Settle(900); Invoke("page-tasks-button"); Find("page-tasks-panel"); Settle(500); Snap("page-tasks-panel");
            try { Invoke("page-tasks-close"); } catch (Exception) { }
        });
        Step("trash-dialog", () => { WsTab("ws-people"); Invoke("ws-trash-btn"); Find("trash-dialog"); Snap("trash-dialog"); });
        Step("name-dialog", () => { Invoke("page-more-blocks"); Invoke("menu-rename"); Find("prompt-input"); Snap("name-dialog"); });
        // page tools (PARITY batch 2): the comments panel, version history, share, the page menu, the icon picker, the lock dialog and the locked page
        Step("page-comments", () =>
        {
            Invoke("page-row-canvas"); Settle(900); Invoke("page-comments-button"); Find("comments-panel"); Settle(700); Snap("page-comments");
            try { Invoke("page-tasks-close"); } catch (Exception) { }
        });
        Step("version-history", () => { Invoke("page-row-canvas"); Settle(700); Invoke("page-options"); Invoke("menu-version-history"); Find("version-dialog"); Settle(900); Snap("version-history"); });
        Step("share-dialog", () => { Invoke("page-row-canvas"); Settle(700); Invoke("page-share"); Find("share-dialog"); Settle(900); Snap("share-dialog"); });
        Step("page-menu", () => { Invoke("page-row-canvas"); Settle(700); Invoke("page-options"); Find("menu-page"); Snap("page-menu"); });
        Step("icon-picker", () => { Invoke("page-row-canvas"); Settle(700); Invoke("page-options"); Invoke("menu-page-icon"); Find("icon-picker"); Settle(500); Snap("icon-picker"); });
        Step("page-icon", () => { Invoke("page-row-canvas"); Settle(700); Invoke("page-options"); Invoke("menu-page-icon"); Invoke("icon-pick-14"); Settle(900); Snap("page-icon"); });
        Step("lock-dialog", () => { Invoke("page-row-sandbox"); Settle(700); Invoke("page-options"); Invoke("menu-lock-page"); Find("lock-dialog"); Settle(500); Snap("lock-dialog"); });
        Step("locked-page", () =>
        {
            Invoke("page-row-sandbox"); Settle(700); Invoke("page-options"); Invoke("menu-lock-page"); Find("lock-dialog");
            h.Type("secret1"); h.Press(TAB); h.Type("secret1"); Settle(300); Invoke("lock-ok"); Settle(900);
            Invoke("page-options"); Invoke("menu-lock-now"); Find("locked-page"); Settle(700); Snap("locked-page");
        });
        // people (PARITY batch 3): the workspace menu with Members and Join with invite link, the Members dialog (roles, pending invites, a link made) and the join dialog
        Step("members", () => { WsTab("ws-people"); Find("members-dialog"); Settle(900); Snap("members"); });
        Step("members-invite", () =>
        {
            WsTab("ws-people"); Find("members-dialog"); Settle(500);
            Find("members-invite-email")!.AsTextBox().Text = "casey@example.com"; Settle(300); Invoke("members-invite-submit"); Find("members-invite-url"); Settle(700); Snap("members-invite");
        });
        Step("join-invite", () =>
        {
            Invoke("rail-account"); Find("menu-account"); Invoke("menu-join-invite"); Find("join-dialog");
            Find("join-input")!.AsTextBox().Text = "https://app.example.com/invite/sample-invite"; Settle(300); Invoke("join-continue"); Find("join-info"); Settle(700); Snap("join-invite");
        });
        Step("assigned-by", () =>   // left16: the Assigned by filter popover (More filters)
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Invoke("ribbon-more-filters"); Invoke("menu-more-assignedby"); Find("menu-assignedby"); Invoke("menu-assignedby-me"); Settle(600); Snap("assigned-by");
            h.Press(ESCAPE); Settle(300); Invoke("ribbon-reset"); Settle(300);
        });
        Step("tasks", () => { Find("rail-tasks")!.Click(); Settle(900); Snap("tasks"); });
        Step("tasks-filters", () =>   // All tasks with a priority and an assignee filter on: the count, the conditions in words and the pressed ribbon buttons
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Invoke("ribbon-priority"); Find("menu-priority"); Snap("tasks-filter-menu"); Invoke("menu-priority-2"); Settle(500);
            Invoke("ribbon-assignee"); Invoke("menu-assignee-me"); h.Press(ESCAPE); Settle(800); Snap("tasks-filters");
            Invoke("ribbon-reset"); Settle(300);
        });
        Step("assignee-filter", () =>   // the Tasks ribbon's Assignee filter with open-task counts (left13)
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Invoke("ribbon-assignee"); Find("menu-assignee-team-staff"); Settle(300); Snap("assignee-filter");
            Invoke("menu-assignee-team-staff"); h.Press(ESCAPE); Settle(300); Invoke("ribbon-reset"); Settle(300);
        });
        Step("workspace-general", () => { OpenSettings("ws-general", true); Find("ws-onenote-open"); Settle(700); Snap("workspace-general"); });
        Step("workspace-teams-colour", () => { OpenSettings("ws-teams", true); Find("team-color-staff"); Settle(500); Snap("workspace-teams-colour"); });
        Step("notifications", () => { Invoke("rail-bell"); Find("inbox-popover"); Find("inbox-item-n1"); Settle(700); Snap("notifications"); });
        // Catch up (the sample has it on): the bell on its Catch up tab, a row hovered (its ×), the notebook menu's Follow ▸ view, the settings group
        Step("catchup", () => { Invoke("rail-bell"); Find("inbox-popover"); Invoke("inbox-tab-catchup"); Find("catchup-row-lists"); Settle(700); Snap("catchup"); });
        Step("catchup-hover", () =>
        {
            Invoke("rail-bell"); Find("inbox-popover"); Invoke("inbox-tab-catchup");
            var row = Find("catchup-row-lists") ?? throw new InvalidOperationException("no row");
            var rr = row.BoundingRectangle; FlaUI.Core.Input.Mouse.MoveTo(new System.Drawing.Point(rr.X + rr.Width / 2, rr.Y + rr.Height / 2));
            // CI's session doesn't always deliver the injected move as a hover: also give the × keyboard focus, which shows it the same way.
            Find("catchup-read-lists")?.Focus(); Settle(600); Snap("catchup-hover");
        });
        Step("catchup-follow-menu", () => { Invoke("notebook-more"); Find("menu-notebook"); Invoke("menu-notebook-follow"); Find("menu-follow"); Settle(500); Snap("catchup-follow-menu"); });
        Step("catchup-settings", () =>
        {
            OpenSettings("notifications");
            var card = Find("settings-catchup-card", 8000) ?? throw new InvalidOperationException("no Catch up group");
            var wr = w.BoundingRectangle; FlaUI.Core.Input.Mouse.MoveTo(new System.Drawing.Point(wr.X + wr.Width * 3 / 4, wr.Y + wr.Height / 2));   // over the settings page (the card itself is below the fold)
            for (var i = 0; i < 12; i++) { FlaUI.Core.Input.Mouse.Scroll(-3); Thread.Sleep(60); }
            Settle(700); Snap("catchup-settings");
        });
        Step("share-link", () => { Invoke("page-row-canvas"); Settle(700); Invoke("page-share"); Find("share-dialog"); Invoke("share-link-create"); Find("share-link-url"); Settle(700); Snap("share-link"); });
        Step("delete-account", () => { OpenSettings("password"); Invoke("settings-delete-account"); Find("delete-account-dialog"); Find("delete-account-preview"); Settle(900); Snap("delete-account"); });
        Step("calendar", () => { Find("rail-tasks")!.Click(); Invoke("ribbon-my-tasks"); Invoke("tasks-show-calendar"); Settle(900); Snap("calendar"); Invoke("tasks-show-list"); });
        Step("settings", () => { OpenSettings(null); Snap("settings"); });
        Step("settings-password", () => { OpenSettings("password"); Snap("settings-password"); });
        Step("settings-notifications", () => { OpenSettings("notifications"); Snap("settings-notifications"); });
        Step("settings-apps", () => { OpenSettings("apps"); Snap("settings-apps"); });
        Step("settings-appearance", () => { OpenSettings("appearance"); Snap("settings-appearance"); });
        Step("settings-accent", () => { OpenSettings("appearance"); Invoke("settings-accent-teal"); Settle(500); Snap("settings-accent"); Invoke("settings-accent-blue"); });
        Step("template-empty-page", () =>   // a new, blank page: the strip offers the templates; then one is used and "Start blank" shows
        {
            Invoke("section-more-empty"); Find("menu-section"); Invoke("menu-new-page"); Find("empty-template-more"); Settle(900); Snap("template-empty-page");
            Invoke("empty-template-meeting-notes"); Find("page-start-blank"); Settle(900); Snap("template-applied");
        });
        Step("template-manager", () => { Invoke("section-more-empty"); Find("menu-section"); Invoke("menu-manage-templates"); Find("template-rename-weekly-review"); Settle(600); Snap("template-manager"); });
        Step("default-template", () => { Invoke("section-more-empty"); Find("menu-section"); Invoke("menu-default-template"); Find("default-template-inherit"); Settle(600); Snap("default-template"); });
        // left4: saved views (the sidebar list, the ribbon's menu, a view opened), the bulk bar and its date menu, the outline list, the block menu, the Linked tab
        Step("saved-views", () =>
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Invoke("ribbon-saved-views"); Find("menu-saved-views"); Settle(400); Snap("saved-views-menu");
            Invoke("menu-view-view-urgent"); Find("tasks-view-name"); Settle(800); Snap("saved-views");
            Invoke("ribbon-saved-views"); Find("menu-saved-views"); Invoke("menu-views-new"); Settle(300);
        });
        // left8: Send feedback (from the shortcut sheet's Help group, with a draft) and a page in the Trash opened read-only (restored again after the shot)
        Step("feedback-dialog", () =>
        {
            Invoke("rail-account"); Find("menu-account"); Invoke("menu-shortcuts"); Find("shortcuts-sheet"); Invoke("shortcuts-feedback"); Find("feedback-dialog");
            Find("feedback-input")!.AsTextBox().Text = "The new page colours are lovely. Could the grid be a little fainter?"; Settle(700); Snap("feedback-dialog");
        });
        Step("trashed-page", () =>
        {
            Invoke("page-more-lists"); Invoke("menu-delete-page"); Invoke("confirm-ok"); Settle(700);
            Invoke("rail-account"); Find("menu-account"); Invoke("menu-workspaces"); Invoke("ws-open-workspace"); Invoke("ws-trash-btn"); Find("trash-dialog"); Settle(500); Snap("trash-dialog-page");
            Invoke("trash-open-lists"); Find("trash-banner"); Settle(900); Snap("trashed-page");
            Invoke("trash-banner-restore"); Settle(700);
        });
        Step("bulk-bar", () =>
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Invoke("tasks-select"); Find("bulk-bar"); Invoke("task-row-t-launch"); Invoke("task-row-t-welcome"); Settle(700); Snap("bulk-bar");
            Invoke("bulk-due"); Find("menu-pick-due"); Settle(400); Snap("bulk-date-menu");
            h.Press(ESCAPE); Settle(300);
            try { Invoke("bulk-done"); } catch (Exception) { }
        });
        // tasks-inline-persist: a task row's chips open their menus in place; the ribbon's Select tasks mode (empty bar, then two picked); Settings › Opening
        Step("task-row-due", () =>
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Invoke("task-due-t-launch"); Find("menu-pick-due"); Settle(500); Snap("task-row-due-menu");
        });
        Step("task-row-tags", () =>
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Find("task-priority-t-launch")!.Focus(); Settle(400);   // the keyboard on the row shows its empty chips (no tags yet: the faint tag chip)
            Invoke("task-tags-t-launch"); Find("menu-pick-tags"); Settle(500); Snap("task-row-tags-menu");
        });
        Step("task-row-priority", () =>
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Invoke("task-priority-t-launch"); Find("menu-pick-priority"); Settle(500); Snap("task-row-priority-menu");
        });
        Step("task-row-rename", () =>
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Find("task-title-t-welcome")!.Click(); Find("task-rename-input"); Settle(500); Snap("task-row-rename");
            h.Press(ESCAPE); Settle(300);
        });
        Step("tasks-select-mode", () =>
        {
            Find("rail-tasks")!.Click(); Settle(500); Invoke("ribbon-all-tasks"); Settle(500);
            Invoke("ribbon-select-tasks"); Find("bulk-bar"); Settle(600); Snap("tasks-select-empty");
            Find("task-row-t-launch")!.Click(); Settle(300); Find("task-row-t-welcome")!.Click(); Settle(600); Snap("tasks-select-picked");
            if (Exists("bulk-more")) { Invoke("bulk-more"); Find("bulk-more-menu"); Settle(400); Snap("tasks-select-more"); h.Press(ESCAPE); Settle(300); }   // task-model servers only (not the sample)
            try { Invoke("bulk-done"); } catch (Exception) { }
        });
        Step("settings-opening", () => { OpenSettings("opening"); Snap("settings-opening"); });
    }
}
