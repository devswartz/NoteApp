// The Windows BDD step registry (docs/testing/bdd.md, sections 5 and 8): vocabulary step id -> code that drives the app through FlaUI (UIA3), with real mouse
// and keyboard input. When-steps act like a user (click visible elements, type through the keyboard, drag with the mouse); Then-steps wait for their condition
// (10 s) and read real elements, except counts, caret, scroll and save state, which come from the hidden bdd-page-state readout (section 6).
// A step id missing here is reported as pending by BddRuntime, never as a failure.
#nullable enable
using System.Drawing;
using System.Text.RegularExpressions;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Input;
using FlaUI.Core.WindowsAPI;

namespace Notivelo.Windows.UiTests.Bdd;

public static class Steps
{
    public static readonly Dictionary<string, Action<BddWorld, string[]>> Registry = new()
    {
        // ---- setup and app ----
        ["app.signed_in_sample"] = (w, _) =>
        {
            w.App?.Dispose();
            w.App = BddApp.Launch(w.Picks);
            w.Screenshot = w.App.Screenshot;
        },
        ["app.restart"] = (w, _) => w.RequireApp().Restart(),
        ["files.next_pick"] = (w, a) =>
        {
            // the picks went to the app at launch (NV_BDD_PICKS); this step only checks its file is the next one in the queue
            var next = w.Noted.TryGetValue("picks.next", out var n) ? (int)n! : 0;
            if (next >= w.Picks.Count || w.Picks[next] != a[0]) throw new InvalidOperationException($"\"{a[0]}\" is not next in the scenario's picks ({string.Join(", ", w.Picks)})");
            w.Noted["picks.next"] = next + 1;
        },

        // ---- navigation and pages ----
        ["nav.open_notebook"] = (w, a) =>
        {
            var app = w.RequireApp();
            app.Click("notebook-picker");
            var menu = app.OpenMenu();
            var item = BddApp.Until(() => app.TryFind("notebook-" + Slug(a[0])), "the notebook \"" + a[0] + "\" in the notebook menu");
            BddApp.Click(item);
            BddApp.Until(() => SidebarNotebook(app).Contains(a[0]), "the sidebar to show the notebook " + a[0], () => SidebarNotebook(app));
        },
        ["nav.open_section"] = (w, a) => OpenSection(w.RequireApp(), a[0]),
        ["nav.open_page"] = (w, a) => OpenPage(w.RequireApp(), a[0]),
        ["nav.sidebar_has_notebook"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => SidebarNotebook(app).Contains(a[0]), "the sidebar to show the notebook " + a[0], () => SidebarNotebook(app));
        },
        ["nav.page_list_has"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => PageRow(app, a[0]) is not null, "a page \"" + a[0] + "\" in the page list", () => string.Join(", ", PageRows(app).Select(BddApp.Name)));
        },
        ["nav.page_list_lacks"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => PageRows(app).Count > 0 && PageRow(app, a[0]) is null, "no page \"" + a[0] + "\" in the page list", () => string.Join(", ", PageRows(app).Select(BddApp.Name)));
        },
        ["nav.page_is_open"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => app.PageTitle == a[0], "the page \"" + a[0] + "\" to be open", () => "title " + (app.PageTitle ?? "(none)"));
        },
        ["page.create"] = (w, _) =>
        {
            var app = w.RequireApp();
            var before = app.PageState;
            app.Click("pages-new-page");
            BddApp.Until(() => app.PageTitle == "Untitled", "the new page to open", () => "title " + (app.PageTitle ?? "(none)") + "; was " + BddApp.Key(before, "title"));
        },
        ["page.set_title"] = (w, a) =>
        {
            var app = w.RequireApp();
            app.Click("page-title");
            BddApp.Until(() => app.TryFind("page-title-edit") is { } e && e.Properties.HasKeyboardFocus.ValueOrDefault, "the page title to be editable");
            Keys.TypeSimultaneously(VirtualKeyShort.CONTROL, VirtualKeyShort.KEY_A);
            Keyboard.Type(a[0]);
            Keys.Type(VirtualKeyShort.RETURN);
            BddApp.Until(() => app.PageTitle == a[0], "the page title to read " + a[0], () => "title " + (app.PageTitle ?? "(editing)"));
        },
        ["page.rename_in_list"] = (w, a) =>
        {
            var app = w.RequireApp();
            var row = BddApp.Until(() => PageRow(app, a[0]), "the page \"" + a[0] + "\" in the page list");
            BddApp.PointAt(BddApp.Center(row));
            Mouse.Click(MouseButton.Right);
            var menu = app.OpenMenu();
            BddApp.Click(BddApp.Until(() => BddApp.MenuItem(menu, "Rename"), "Rename in the page's menu"));
            // in place, as the web: the row's name becomes a box (no dialog)
            BddApp.Until(() => app.TryFind("rename-input") is { } e && e.Properties.HasKeyboardFocus.ValueOrDefault, "the Rename field in the row to have the keyboard");
            Keys.TypeSimultaneously(VirtualKeyShort.CONTROL, VirtualKeyShort.KEY_A);
            Keyboard.Type(a[1]);
            Keys.Type(VirtualKeyShort.RETURN);
            BddApp.Until(() => PageRow(app, a[1]) is not null, "the renamed page \"" + a[1] + "\" in the page list", () => string.Join(", ", PageRows(app).Select(BddApp.Name)));
        },
        ["page.open_menu"] = (w, _) =>
        {
            var app = w.RequireApp();
            app.Click("page-options");
            app.OpenMenu();
        },
        ["page.saved"] = (w, _) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => app.StateInt("saved") == 1, "the page to be saved", () => app.PageState);
        },
        ["page.printouts"] = (w, a) => WaitState(w.RequireApp(), "printouts", int.Parse(a[0]), "PDF printouts"),

        // ---- menus and ribbon ----
        ["menu.choose"] = (w, a) =>
        {
            var app = w.RequireApp();
            var menu = app.OpenMenu();
            BddApp.Click(BddApp.Until(() => BddApp.MenuItem(menu, a[0]), "\"" + a[0] + "\" in the open menu", () => MenuText(menu)));
        },
        ["menu.has"] = (w, a) =>
        {
            var app = w.RequireApp();
            var menu = app.OpenMenu();
            BddApp.Until(() => BddApp.MenuItem(menu, a[0]) is not null, "\"" + a[0] + "\" in the open menu", () => MenuText(menu));
        },
        ["menu.lacks"] = (w, a) =>
        {
            var app = w.RequireApp();
            var menu = app.OpenMenu();
            if (BddApp.MenuItem(menu, a[0]) is not null) throw new InvalidOperationException($"the open menu has \"{a[0]}\": {MenuText(menu)}");
        },
        ["ribbon.click"] = (w, a) =>
        {
            var app = w.RequireApp();
            var id = a[0] switch
            {
                "Task" => "ribbon-task", "Task menu" => "ribbon-task-menu", "Bullets" => "ribbon-bulleted-list", "Numbering" => "ribbon-numbered-list",
                "Table" => "ribbon-table", "Image" => "ribbon-picture", "Draw" => "ribbon-draw",
                _ => throw new ArgumentException("unknown ribbon button " + a[0]),
            };
            BddApp.Click(app.Find(id));
        },

        // ---- editor ----
        ["edit.click_end_of_text"] = (w, a) =>
        {
            var app = w.RequireApp();
            var (box, line) = BddApp.UntilValue(() => LineWith(app, a[0]), "a box line with the text \"" + a[0] + "\"");
            ClickLineEnd(app, box, line);
            var id = BddApp.Id(box)["box-box-".Length..];
            BddApp.Until(() => Caret(app) is { } c && c.StartsWith(id + ":" + (line + 1) + ":"),
                "the caret on that line", () => CaretSeen(app));
        },
        ["edit.caret_line_start"] = (w, a) =>
        {
            var app = w.RequireApp();
            var n = int.Parse(a[0]);
            var box = BddApp.Until(() => BoxWith(app, a[1]), "a box with the text \"" + a[1] + "\"");
            var id = BddApp.Id(box)["box-box-".Length..];
            ClickLineEnd(app, box, 0);
            BddApp.Until(() => Caret(app)?.StartsWith(id + ":") == true, "the caret in the box", () => CaretSeen(app));
            Keys.TypeSimultaneously(VirtualKeyShort.CONTROL, VirtualKeyShort.HOME);
            BddApp.Until(() => Caret(app) == id + ":1:0", "the caret at the start of the box", () => CaretSeen(app));
            for (var i = 1; i < n; i++)
            {
                Keys.Type(VirtualKeyShort.DOWN);
                var want = id + ":" + (i + 1) + ":0";
                BddApp.Until(() => Caret(app) == want, "the caret at the start of line " + (i + 1), () => CaretSeen(app));
            }
        },
        ["edit.click_after_image"] = (w, _) =>
        {
            var app = w.RequireApp();
            var (box, line) = BddApp.UntilValue(() => ImageLine(app), "a box with an image");
            var bands = Bands(box);
            var r = box.BoundingRectangle;
            var s = app.Scale;
            var (_, top, height) = bands[line];
            // just right of the image's bottom-right corner (the picture is 160 wide at the box's left), inside the box. Keep it close:
            // more than 48 px past the picture is the space beside it, where a click starts a new box (docs/design/images.md phase A),
            // and the box's text inset is not exactly the 10 px assumed here (40 landed past 48)
            var p = new Point(r.Left + (int)((10 + 160 + 16) * s), r.Top + (int)((top + height - 6) * s));
            BddApp.ClickAt(p);
            BddApp.Until(() => Caret(app) is { } c && c != "none", "the caret in the image's box", () => CaretSeen(app));
        },
        ["edit.click_beside_image"] = (w, _) =>
        {
            var app = w.RequireApp();
            var (box, line) = BddApp.UntilValue(() => ImageLine(app), "a box with an image");
            var imageBox = BddApp.Id(box)["box-box-".Length..];
            var bands = Bands(box);
            var r = box.BoundingRectangle;
            var s = app.Scale;
            var (_, top, height) = bands[line];
            // 120 px right of the picture's right edge (it is 160 wide at the box's left), level with its middle: well past the 48 px
            // that still put the caret after it (docs/design/images.md), so a new box starts there
            var p = new Point(r.Left + (int)((10 + 160 + 120) * s), r.Top + (int)((top + height / 2) * s));
            BddApp.ClickAt(p);
            BddApp.Until(() => Caret(app) is { } c && c != "none" && !c.StartsWith(imageBox + ":"), "the caret in a new box beside the image", () => CaretSeen(app));
        },
        ["edit.leave_boxes"] = (w, _) =>
        {
            var app = w.RequireApp();
            for (var i = 0; i < 4 && !NoCaret(app); i++)
            {
                Keys.Type(VirtualKeyShort.ESCAPE);
                try { BddApp.Until(() => NoCaret(app), "no caret", ms: 1500); } catch (TimeoutException) { }
            }
            BddApp.Until(() => NoCaret(app), "no text box with the caret", () => app.PageState);
        },
        ["edit.type"] = (w, a) => { w.RequireApp(); Keyboard.Type(a[0]); },
        ["edit.press"] = (w, a) => { w.RequireApp(); Press(a[0]); },
        ["edit.page_contains"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => PageText(app).Contains(a[0]), "the page to contain \"" + a[0] + "\"", () => PageText(app));
        },
        ["edit.page_lacks"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => !PageText(app).Contains(a[0]), "the page not to contain \"" + a[0] + "\"", () => PageText(app));
        },
        ["edit.box_line_count"] = (w, a) =>
        {
            var app = w.RequireApp();
            var n = int.Parse(a[1]);
            BddApp.Until(() => BoxWith(app, a[0]) is { } b && Lines(b).Length == n, $"the box with \"{a[0]}\" to have {n} lines",
                () => BoxWith(app, a[0]) is { } b ? Show(Lines(b)) : "(no box)");
        },
        ["edit.box_line_reads"] = (w, a) =>
        {
            var app = w.RequireApp();
            var n = int.Parse(a[0]);
            BddApp.Until(() => BoxWith(app, a[1]) is { } b && Lines(b) is var l && l.Length >= n && l[n - 1].Trim() == a[2],
                $"line {n} of the box with \"{a[1]}\" to read \"{a[2]}\"", () => BoxWith(app, a[1]) is { } b ? Show(Lines(b)) : "(no box)");
        },
        ["edit.line_after_image"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => ImageLine(app) is { } il && Lines(il.Box) is var l && il.Line + 1 < l.Length && l[il.Line + 1].Trim() == a[0],
                "the line after the image to read \"" + a[0] + "\"", () => ImageLine(app) is { } il ? Show(Lines(il.Box)) + " (image line " + (il.Line + 1) + ")" : "(no image)");
        },
        ["edit.no_box_focused"] = (w, _) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => NoCaret(app), "no text box with the caret", () => app.PageState);
        },
        ["edit.count_text_boxes"] = (w, a) => WaitState(w.RequireApp(), "boxes", int.Parse(a[0]), "text boxes"),
        ["edit.count_bullets"] = (w, a) => WaitState(w.RequireApp(), "bullets", int.Parse(a[0]), "bullet items"),
        ["edit.count_numbered"] = (w, a) => WaitState(w.RequireApp(), "numbered", int.Parse(a[0]), "numbered items"),
        ["edit.count_tables"] = (w, a) => WaitState(w.RequireApp(), "tables", int.Parse(a[0]), "tables"),
        ["edit.count_images"] = (w, a) => WaitState(w.RequireApp(), "images", int.Parse(a[0]), "images"),
        ["image.float"] = (w, _) =>
        {
            var app = w.RequireApp();
            BddApp.ClickAt(ImageCenter(app));
            BddApp.Click(BddApp.Until(() => app.TryFind("image-float"), "the image bar's Float on page"));
        },
        ["image.put_back"] = (w, _) =>
        {
            var app = w.RequireApp();
            BddApp.ClickAt(ImageCenter(app));
            BddApp.Click(BddApp.Until(() => app.TryFind("image-put-back"), "the image bar's Put back in text"));
        },
        ["image.drag_to_canvas"] = (w, _) =>
        {
            var app = w.RequireApp();
            var s = app.Scale;
            var start = ImageCenter(app);
            // 200 px under the lowest box: empty canvas
            var bottom = Boxes(app).Max(b => b.BoundingRectangle.Bottom);
            var end = new Point(start.X, bottom + (int)(200 * s));
            BddApp.PointAt(start);
            Mouse.Down(MouseButton.Left);
            try
            {
                // past the 4 px slop first, then on in steps so the app sees the pointer travel
                BddApp.MoveMouse(new Point(start.X, start.Y + (int)(12 * s)));
                const int steps = 8;
                for (var i = 1; i <= steps; i++)
                {
                    BddApp.MoveMouse(new Point(start.X, start.Y + (end.Y - start.Y) * i / steps));
                    System.Threading.Thread.Sleep(40);
                }
                BddApp.MoveMouse(new Point(end.X + 1, end.Y));
                BddApp.MoveMouse(end);
                System.Threading.Thread.Sleep(80);
            }
            finally { Mouse.Up(MouseButton.Left); }
        },
        ["page.picture_boxes"] = (w, a) => WaitState(w.RequireApp(), "pictureBoxes", int.Parse(a[0]), "picture boxes"),

        // ---- tasks ----
        ["task.shown"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => TaskIdOf(app, a[0]) is not null, "a task \"" + a[0] + "\" on the page", () => TaskTitles(app));
        },
        ["task.count"] = (w, a) => WaitState(w.RequireApp(), "tasks", int.Parse(a[0]), "tasks"),
        ["task.click_checkbox"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Click(Circle(app, a[0]));
        },
        ["task.press_checkbox"] = (w, a) =>
        {
            var app = w.RequireApp();
            var p = BddApp.Center(Circle(app, a[0]));
            BddApp.PointAt(p);
            Mouse.Down(MouseButton.Left);
            w.Noted["mouse.down"] = p;
        },
        ["task.release"] = (w, _) =>
        {
            w.RequireApp();
            if (w.Noted.TryGetValue("mouse.down", out var p) && p is Point pt) BddApp.PointAt(pt);
            Mouse.Up(MouseButton.Left);
            w.Noted.Remove("mouse.down");
        },
        ["task.done"] = (w, a) => WaitDone(w.RequireApp(), a[0], true),
        ["task.not_done"] = (w, a) => WaitDone(w.RequireApp(), a[0], false),
        ["task.click_title_end"] = (w, a) =>
        {
            var app = w.RequireApp();
            var id = BddApp.Until(() => TaskIdOf(app, a[0]), "the task \"" + a[0] + "\"");
            var t = app.Find("task-line-text-" + id);
            var r = t.BoundingRectangle;
            // exactly one click at the end of the title's text (textw: the drawn text's width; the label spans the whole column)
            var textw = double.TryParse(BddApp.Key(BddApp.Status(t), "textw"), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var tw) ? tw : r.Width / app.Scale;
            BddApp.ClickAt(new Point(r.Left + (int)Math.Round((textw - 2) * app.Scale), r.Top + r.Height / 2));
        },
        ["task.caret_in_title"] = (w, a) =>
        {
            var app = w.RequireApp();
            var id = BddApp.Until(() => TaskIdOf(app, a[0]), "the task \"" + a[0] + "\"");
            BddApp.Until(() => BddApp.Key(app.PageState, "caretTask") == id + ":" + a[0].Length, "the caret at the end of the title of " + a[0],
                () => app.PageState + "; title fields: " + string.Join(" ", app.All("task-line-title-").Select(e => BddApp.Id(e) + " focus=" + e.Properties.HasKeyboardFocus.ValueOrDefault + " \"" + BddApp.Value(e) + "\"")) + "; pointer " + Mouse.Position);
        },
        ["task.scroll_into_view"] = (w, a) =>
        {
            var app = w.RequireApp();
            var scroller = app.Find("page-scroll");
            var view = scroller.BoundingRectangle;
            BddApp.PointAt(new Point(view.Left + view.Width / 2, view.Top + view.Height / 2));
            bool InView()
            {
                var c = Circle(app, a[0], 1000).BoundingRectangle;
                return c.Height > 0 && c.Top >= view.Top + 40 && c.Bottom <= view.Bottom - 40;
            }
            for (var i = 0; i < 80 && !SafeTrue(InView); i++)
            {
                var y = app.StateInt("scrollY");
                Mouse.Scroll(-2);
                BddApp.Until(() => app.StateInt("scrollY") != y || SafeTrue(InView), "the page to scroll", () => app.PageState, 3000);
            }
            BddApp.Until(() => SafeTrue(InView), "task \"" + a[0] + "\" in view");
            if (app.StateInt("scrollY") <= 0) throw new InvalidOperationException("the page did not scroll: " + app.PageState);
        },
        ["page.note_scroll"] = (w, _) =>
        {
            var app = w.RequireApp();
            w.Noted["scrollY"] = BddApp.Until(() => app.StateInt("scrollY") is var y && y >= 0 ? (object)y : null, "the scroll position");
        },
        ["page.scroll_unchanged"] = (w, _) =>
        {
            var app = w.RequireApp();
            var noted = (int)w.Noted["scrollY"]!;
            BddApp.Until(() => Math.Abs(app.StateInt("scrollY") - noted) <= 2, "the scroll position to be " + noted, () => app.PageState);
            // a stability window, not a wait: still unchanged after 500 ms (a late jump fails)
            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 500)
            {
                var y = app.StateInt("scrollY");
                if (Math.Abs(y - noted) > 2) throw new InvalidOperationException($"the page scrolled from {noted} to {y}");
                Thread.Sleep(50);
            }
        },
        ["page.badge"] = (w, a) => WaitBadge(w.RequireApp(), int.Parse(a[0])),
        ["page.badge_none"] = (w, _) => WaitBadge(w.RequireApp(), 0),

        // ---- notifications ----
        ["inbox.open"] = (w, _) =>
        {
            var app = w.RequireApp();
            app.Click("rail-bell");
            app.Find("inbox-popover");
        },
        ["inbox.bell_unread"] = (w, a) => WaitBell(w.RequireApp(), $"Notifications, {a[0]} unread"),
        ["inbox.bell_none"] = (w, _) => WaitBell(w.RequireApp(), "Notifications"),
        ["inbox.mark_all"] = (w, _) => w.RequireApp().Click("inbox-mark-all"),
        ["inbox.clear_read"] = (w, _) => w.RequireApp().Click("inbox-clear-read"),
        ["inbox.show_read"] = (w, _) => w.RequireApp().Click("inbox-show-read"),
        ["inbox.dismiss"] = (w, a) =>
        {
            var app = w.RequireApp();
            var row = BddApp.Until(() => InboxRow(app, a[0]), "the notification \"" + a[0] + "\"");
            var id = BddApp.Id(row)["inbox-item-".Length..];
            // the row's Dismiss button shows while the pointer is over the row
            BddApp.PointAt(BddApp.Center(row));
            BddApp.Click(app.Find("inbox-dismiss-" + id));
            BddApp.Until(() => InboxRow(app, a[0]) is null, "the notification to leave the list");
        },
        ["inbox.shows"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => InboxRow(app, a[0]) is not null, "the notification \"" + a[0] + "\" in the list", () => InboxText(app));
        },
        ["inbox.lacks"] = (w, a) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => app.TryFind("inbox-popover") is not null && InboxRow(app, a[0]) is null, "no notification \"" + a[0] + "\" in the list", () => InboxText(app));
        },

        // ---- locked pages ----
        ["lock.is_locked"] = (w, _) =>
        {
            var app = w.RequireApp();
            BddApp.Until(() => app.TryFind("locked-page") is not null && Boxes(app).Count == 0 && app.StateInt("locked") == 1,
                "the lock screen", () => app.PageState);
        },
        ["lock.unlock"] = (w, _) =>
        {
            var app = w.RequireApp();
            app.Click("unlock-password");
            BddApp.Until(() => app.TryFind("unlock-password") is { } e && e.Properties.HasKeyboardFocus.ValueOrDefault, "the password field to have the keyboard");
            Keyboard.Type(app.Fixture.LockedPassword);
            app.Click("unlock-ok");
            BddApp.Until(() => app.TryFind("locked-page") is null && app.StateInt("locked") == 0, "the page to unlock", () => app.PageState);
        },

        // ---- layout ----
        ["layout.note_width"] = (w, a) => w.Noted["width:" + a[0]] = Width(w.RequireApp(), a[0]),
        ["layout.drag_resizer"] = (w, a) =>
        {
            var app = w.RequireApp();
            var by = int.Parse(a[1]);
            var before = Width(app, a[0]);
            var grip = app.Find(ResizerId(a[0]));
            var start = BddApp.Center(grip);
            var s = app.Scale;
            BddApp.PointAt(start);
            Mouse.Down(MouseButton.Left);
            try
            {
                // in steps of 10, each one waited for: the panel follows the pointer (a burst of moves straight after the press can arrive before the grip has the pointer)
                var steps = Math.Max(1, Math.Abs(by) / 10);
                for (var i = 1; i <= steps; i++)
                {
                    var want = before + (double)by * i / steps;
                    var x = start.X + (int)Math.Round(by * s * i / steps);
                    var nudge = 0;
                    // each check moves the pointer there again (a 1 px nudge, so the app sees a move), in case the last move came too early
                    BddApp.Until(() => { nudge ^= 1; BddApp.MoveMouse(new Point(x, start.Y + nudge)); return Math.Abs(Width(app, a[0]) - want) <= 1.5; },
                        $"the {a[0]} to follow the drag to {want}", () => $"width {Width(app, a[0])}; scale {s}; start {start}; target x {x}; pointer {Mouse.Position}", 3000);
                }
            }
            finally { Mouse.Up(MouseButton.Left); }
        },
        ["layout.wider_by"] = (w, a) =>
        {
            var app = w.RequireApp();
            var noted = (double)w.Noted["width:" + a[0]]!;
            var by = int.Parse(a[1]);
            BddApp.Until(() => Math.Abs(Width(app, a[0]) - noted - by) <= 2, $"the {a[0]} to be {by} wider than {noted}", () => "width " + Width(app, a[0]));
        },
        ["layout.width_as_noted"] = (w, a) =>
        {
            var app = w.RequireApp();
            var noted = (double)w.Noted["width:" + a[0]]!;
            BddApp.Until(() => Math.Abs(Width(app, a[0]) - noted) <= 2, $"the {a[0]} to be {noted} wide", () => "width " + Width(app, a[0]));
        },

        // ---- ink ----
        ["ink.start"] = (w, _) =>
        {
            var app = w.RequireApp();
            if (app.TryFind("ink-tool-pen") is null) BddApp.Click(app.Find("ribbon-draw"));
            BddApp.Click(app.Find("ink-tool-pen"));
            app.Find("ink-overlay");
        },
        ["ink.stroke"] = (w, _) =>
        {
            var app = w.RequireApp();
            var k = w.Noted.TryGetValue("ink.strokes", out var n) ? (int)n! : 0;
            w.Noted["ink.strokes"] = k + 1;
            var before = app.StateInt("ink");
            var o = app.Find("ink-overlay").BoundingRectangle;
            var s = app.Scale;
            // empty page space below the Ink page's one box (48 + one line), each stroke a little lower
            var y = o.Top + (int)((260 + 50 * k) * s);
            var x0 = o.Left + (int)(80 * s);
            var len = (int)(200 * s);
            BddApp.PointAt(new Point(x0, y));
            Mouse.Down(MouseButton.Left);
            try { for (var i = 1; i <= 40; i++) BddApp.MoveMouse(new Point(x0 + len * i / 40, y + (int)(12 * s * Math.Sin(i / 6.0)))); }
            finally { Mouse.Up(MouseButton.Left); }
            BddApp.Until(() => app.StateInt("ink") == before + 1, "the stroke on the page", () => app.PageState);
        },
        ["ink.stop"] = (w, _) =>
        {
            var app = w.RequireApp();
            BddApp.Click(app.Find("ribbon-draw"));
            BddApp.Until(() => app.TryFind("ink-tool-pen") is null, "the pen row to close");
        },
        ["ink.count"] = (w, a) => WaitState(w.RequireApp(), "ink", int.Parse(a[0]), "ink strokes"),
    };

    // ---- helpers ----

    private static string Slug(string text) => Regex.Replace(new string(text.ToLowerInvariant().Select(c => char.IsLetterOrDigit(c) ? c : '-').ToArray()), "-+", "-").Trim('-');

    private static bool SafeTrue(Func<bool> f) { try { return f(); } catch { return false; } }

    private static void WaitState(BddApp app, string key, int want, string what) =>
        BddApp.Until(() => app.StateInt(key) == want, $"the page to have {want} {what}", () => app.PageState);

    private static string SidebarNotebook(BddApp app) =>
        app.TryFind("notebook-picker") is { } p ? BddApp.Name(p) + " " + string.Join(" ", p.FindAllDescendants().Select(BddApp.Name)) : "";

    /// <summary>The page list's rows: the pages panel's (wide windows), else the sidebar tree's.</summary>
    private static IReadOnlyList<AutomationElement> PageRows(BddApp app) => app.All("page-row-", app.TryFind("pages-panel"));

    private static AutomationElement? PageRow(BddApp app, string title) => PageRows(app).FirstOrDefault(e => BddApp.Name(e) == title);

    private static void OpenSection(BddApp app, string name)
    {
        var row = BddApp.Until(() => app.All("section-row-").FirstOrDefault(e => BddApp.Name(e) == name), "the section \"" + name + "\" in the sidebar");
        BddApp.Click(row);
        // the pages panel shows that section's name over its pages
        BddApp.Until(() => app.TryFind("pages-panel") is not { } p || p.FindAllDescendants().Any(e => BddApp.Name(e) == name && BddApp.Id(e).Length == 0),
            "the page list of " + name);
    }

    private static void OpenPage(BddApp app, string title)
    {
        var row = PageRow(app, title);
        if (row is null && app.Fixture.Pages.TryGetValue(title, out var where)) { OpenSection(app, where.Section); }
        row = BddApp.Until(() => PageRow(app, title), "the page \"" + title + "\" in the page list", () => string.Join(", ", PageRows(app).Select(BddApp.Name)));
        BddApp.Click(row);
        BddApp.Until(() => app.PageTitle == title || (BddApp.Key(app.PageState, "title") == title && app.StateInt("locked") == 1),
            "the page \"" + title + "\" to open", () => "title " + (app.PageTitle ?? "(none)") + "; " + app.PageState);
    }

    private static string MenuText(AutomationElement menu)
    {
        try { return string.Join(" | ", menu.FindAllChildren().Select(BddApp.Name).Where(n => n.Length > 0)); } catch { return "(menu closed)"; }
    }

    private static void Press(string key)
    {
        var map = new Dictionary<string, VirtualKeyShort>
        {
            ["Enter"] = VirtualKeyShort.RETURN, ["Backspace"] = VirtualKeyShort.BACK, ["Delete"] = VirtualKeyShort.DELETE, ["Tab"] = VirtualKeyShort.TAB,
            ["Escape"] = VirtualKeyShort.ESCAPE,
        };
        switch (key)
        {
            case "Shift+Tab": Keys.TypeSimultaneously(VirtualKeyShort.SHIFT, VirtualKeyShort.TAB); break;
            case "Mod+Z": Keys.TypeSimultaneously(VirtualKeyShort.CONTROL, VirtualKeyShort.KEY_Z); break;
            case "Mod+Shift+Z": Keys.TypeSimultaneously(VirtualKeyShort.CONTROL, VirtualKeyShort.SHIFT, VirtualKeyShort.KEY_Z); break;
            case "Mod+A": Keys.TypeSimultaneously(VirtualKeyShort.CONTROL, VirtualKeyShort.KEY_A); break;
            default:
                if (!map.TryGetValue(key, out var k)) throw new ArgumentException("unknown key " + key);
                Keys.Type(k);
                break;
        }
    }

    // ---- boxes ----

    private static IReadOnlyList<AutomationElement> Boxes(BddApp app) =>
        app.TryFind("page-scroll") is { } root ? app.All("box-box-", root) : Array.Empty<AutomationElement>();

    /// <summary>The box's block lines (its view text, one line per block line; objects such as images and task titles are U+FFFC).</summary>
    private static string[] Lines(AutomationElement box) => BddApp.Value(box).Split('\n');

    private static string Show(string[] lines) => string.Join(" / ", lines.Select((l, i) => $"{i + 1}:\"{l.Replace("￼", "[obj]")}\""));

    private static AutomationElement? BoxWith(BddApp app, string text) => Boxes(app).FirstOrDefault(b => BddApp.Value(b).Contains(text));

    private static (AutomationElement Box, int Line)? LineWith(BddApp app, string text)
    {
        foreach (var b in Boxes(app))
        {
            var lines = Lines(b);
            for (var i = 0; i < lines.Length; i++) if (lines[i].Contains(text)) return (b, i);
        }
        return null;
    }

    /// <summary>The box's line bands from its ItemStatus (<c>bands=kind@top+height,…</c>, BDD mode only).</summary>
    private static List<(string Kind, double Top, double Height)> Bands(AutomationElement box)
    {
        var raw = BddApp.Key(BddApp.Status(box), "bands") ?? "";
        var list = new List<(string, double, double)>();
        foreach (var part in raw.Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            var m = Regex.Match(part, @"^(.*)@(-?[\d.]+)\+([\d.]+)$");
            if (m.Success) list.Add((m.Groups[1].Value, double.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture), double.Parse(m.Groups[3].Value, System.Globalization.CultureInfo.InvariantCulture)));
        }
        return list;
    }

    /// <summary>A screen point on the first image (its line's middle, 60 px in from the box's left: on the picture in a text box and in a picture box).</summary>
    private static Point ImageCenter(BddApp app)
    {
        var (box, line) = BddApp.UntilValue(() => ImageLine(app), "a box with an image");
        var bands = Bands(box);
        var r = box.BoundingRectangle;
        var s = app.Scale;
        var (_, top, height) = bands[line];
        return new Point(r.Left + (int)(60 * s), r.Top + (int)((top + height / 2) * s));
    }

    private static (AutomationElement Box, int Line)? ImageLine(BddApp app)
    {
        foreach (var b in Boxes(app))
        {
            var i = Bands(b).FindIndex(x => x.Kind == "image");
            if (i >= 0) return (b, i);
        }
        return null;
    }

    /// <summary>One click near the right end of a block line (the caret goes to the end of a short line), as Box.Focus does for the first line.</summary>
    private static void ClickLineEnd(BddApp app, AutomationElement box, int line)
    {
        var bands = BddApp.Until(() => Bands(box) is { Count: > 0 } b && b.Count > line && b[line].Top >= 0 ? b : null, "the box's line positions");
        var r = box.BoundingRectangle;
        var s = app.Scale;
        var (_, top, height) = bands[line];
        BddApp.ClickAt(new Point(r.Right - 12, r.Top + (int)((top + height / 2) * s)));
    }

    private static bool NoCaret(BddApp app) => Caret(app) == "none" && BddApp.Key(app.PageState, "caretTask") == "none";

    /// <summary>The caret as <c>boxId:line:col</c> (1-based line) from the box with the keyboard (its ItemStatus <c>focus=1;sel=A,H</c> and its view text), or "none".</summary>
    private static string Caret(BddApp app)
    {
        foreach (var b in Boxes(app))
        {
            var st = BddApp.Status(b);
            if (BddApp.Key(st, "focus") != "1") continue;
            var id = BddApp.Id(b)["box-box-".Length..];
            if (BddApp.Key(st, "sel")?.Split(',') is not { Length: 2 } sel || !int.TryParse(sel[1], out var head)) return id + ":?";
            var lines = Lines(b);
            var off = 0;
            for (var i = 0; i < lines.Length; i++)
            {
                if (head <= off + lines[i].Length) return $"{id}:{i + 1}:{head - off}";
                off += lines[i].Length + 1;
            }
            return $"{id}:{lines.Length}:0";
        }
        return "none";
    }

    private static string CaretSeen(BddApp app) =>
        "caret " + Caret(app) + "; scale " + app.Scale + "; pointer " + Mouse.Position + "; boxes " +
        string.Join(" ", Boxes(app).Select(b => BddApp.Id(b) + "@" + b.BoundingRectangle + " " + string.Join(";", BddApp.Status(b).Split(';').Where(kv => kv.StartsWith("focus=") || kv.StartsWith("sel=") || kv.StartsWith("bands=")))));

    /// <summary>All the page's box text and task titles (what "the page contains" looks in).</summary>
    private static string PageText(BddApp app) =>
        string.Join("\n", Boxes(app).Select(BddApp.Value)) + "\n" + TaskTitles(app);

    // ---- tasks ----

    private static string TaskTitles(BddApp app)
    {
        var root = app.TryFind("page-scroll");
        return string.Join("\n", app.All("task-line-text-", root).Select(BddApp.Name).Concat(app.All("task-line-title-", root).Select(BddApp.Value)));
    }

    /// <summary>The id of the task line titled <paramref name="title"/> on the page (its title label, or the title field while it is being edited).</summary>
    private static string? TaskIdOf(BddApp app, string title)
    {
        var root = app.TryFind("page-scroll");
        if (app.All("task-line-text-", root).FirstOrDefault(e => BddApp.Name(e) == title) is { } t) return BddApp.Id(t)["task-line-text-".Length..];
        if (app.All("task-line-title-", root).FirstOrDefault(e => BddApp.Value(e) == title) is { } f) return BddApp.Id(f)["task-line-title-".Length..];
        return null;
    }

    private static AutomationElement Circle(BddApp app, string title, int ms = BddApp.StepMs)
    {
        var id = BddApp.Until(() => TaskIdOf(app, title), "the task \"" + title + "\" on the page", ms);
        return app.Find("task-line-circle-" + id, ms);
    }

    private static void WaitDone(BddApp app, string title, bool done) =>
        BddApp.Until(() => BddApp.Key(BddApp.Status(Circle(app, title, 2000)), "done") == (done ? "1" : "0"),
            $"task \"{title}\" to be {(done ? "done" : "not done")}", () => BddApp.Status(Circle(app, title, 2000)));

    private static void WaitBadge(BddApp app, int open) =>
        BddApp.Until(() => BddApp.Key(BddApp.Status(app.Find("page-tasks-button", 2000)), "open") == open.ToString(),
            "the page tasks badge to show " + (open == 0 ? "no count" : open.ToString()), () => BddApp.Status(app.Find("page-tasks-button", 2000)));

    // ---- notifications ----

    private static void WaitBell(BddApp app, string name) =>
        BddApp.Until(() => BddApp.Name(app.Find("rail-bell", 2000)) == name, "the bell to read \"" + name + "\"", () => BddApp.Name(app.Find("rail-bell", 2000)));

    private static AutomationElement? InboxRow(BddApp app, string text) =>
        app.TryFind("inbox-popover") is { } pop ? app.All("inbox-item-", pop).FirstOrDefault(e => BddApp.Name(e).Contains(text)) : null;

    private static string InboxText(BddApp app) =>
        app.TryFind("inbox-popover") is { } pop ? string.Join(" | ", app.All("inbox-item-", pop).Select(BddApp.Name)) : "(the notifications are closed)";

    // ---- layout ----

    private static string ResizerId(string which) => which switch
    {
        "sidebar" => "sidebar-resizer",
        "pages panel" => "pages-resizer",
        _ => throw new ArgumentException("unknown resizer " + which),
    };

    /// <summary>The panel's width in device-independent pixels, from its resizer (<c>width=N</c>, as the web's aria-valuenow).</summary>
    private static double Width(BddApp app, string which) =>
        BddApp.Until(() => double.TryParse(BddApp.Key(BddApp.Status(app.Find(ResizerId(which))), "width"), System.Globalization.NumberStyles.Float,
            System.Globalization.CultureInfo.InvariantCulture, out var v) ? (object)v : null, "the width of the " + which) is double d ? d : 0;
}
