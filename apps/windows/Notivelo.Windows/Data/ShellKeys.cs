namespace Notivelo.Windows.Data;

/// <summary>What an app-menu shortcut does (the Mac app's menu.rs, the web's DESKTOP_SHORTCUTS): the keys that stand in for the menu bar Windows has not got.</summary>
public enum ShellKey { None, NewPage, NewTask, Today, Upcoming, MyTasks, Team, AllTasks, Calendar, Notes, Settings, QuickCapture, Activity, Trash, ToggleSidebar, ToggleRibbon, FullScreen, Back, Forward }

/// <summary>Pure rules for the shell's shortcuts (no WinUI: the unit tests compile this file).</summary>
public static class ShellKeys
{
    /// <summary>Ctrl+N new page, Ctrl+Shift+T new task, Ctrl+1 Today, 2 Upcoming, 3 My Tasks, 4 Team, 5 All tasks, 6 Calendar, 8 Notes (7 is not used, as on the Mac), Ctrl+, Settings,
    /// Ctrl+\ the sidebar, Ctrl+F1 the ribbon, F11 full screen.
    /// <paramref name="vk"/> is a virtual-key code (letters and digits as their capitals, the number pad 0x60-0x69, comma 0xBC).</summary>
    public static ShellKey Of(bool ctrl, bool shift, bool alt, int vk)
    {
        if (ctrl && alt && !shift && vk == 0x4E) return ShellKey.QuickCapture;   // Ctrl+Alt+N, the global quick-capture key, also works inside the app (and when another app owns the global one)
        if (vk == 0x7A && !ctrl && !alt && !shift) return ShellKey.FullScreen;   // F11 (the desktop app's Toggle full screen)
        if (!ctrl || alt) return ShellKey.None;
        if (shift) return vk == 0x54 ? ShellKey.NewTask : ShellKey.None;
        if (vk == 0x70) return ShellKey.ToggleRibbon;     // Ctrl+F1 collapses / restores the ribbon (the web's Toolbar.tsx, as in Office)
        if (vk == 0xDC) return ShellKey.ToggleSidebar;    // Ctrl+\ (the web's app.sidebar)
        var digit = vk is >= 0x31 and <= 0x39 ? vk - 0x30 : vk is >= 0x61 and <= 0x69 ? vk - 0x60 : -1;
        return digit switch
        {
            1 => ShellKey.Today, 2 => ShellKey.Upcoming, 3 => ShellKey.MyTasks, 4 => ShellKey.Team, 5 => ShellKey.AllTasks, 6 => ShellKey.Calendar, 8 => ShellKey.Notes,
            _ => vk switch { 0x4E => ShellKey.NewPage, 0xBC => ShellKey.Settings, _ => ShellKey.None },
        };
    }

    /// <summary>A browser's Back and Forward: Alt+Left / Alt+Right, and the keyboard's own Back / Forward keys (0xA6, 0xA7).</summary>
    public static ShellKey History(bool ctrl, bool shift, bool alt, int vk)
    {
        if (ctrl || shift) return ShellKey.None;
        if (vk is 0xA6 or 0xA7) return vk == 0xA6 ? ShellKey.Back : ShellKey.Forward;
        if (!alt) return ShellKey.None;
        return vk switch { 0x25 => ShellKey.Back, 0x27 => ShellKey.Forward, _ => ShellKey.None };
    }

    /// <summary>The web's plain keys (commands.tsx), for when nothing is being typed and no dialog is open: Q new task, N new page. G starts a "G then letter" sequence
    /// (<see cref="GoTo"/>), so it is not a command of its own. Any modifier: none.</summary>
    public static ShellKey Plain(bool ctrl, bool shift, bool alt, int vk) =>
        ctrl || shift || alt ? ShellKey.None : vk switch { 0x51 => ShellKey.NewTask, 0x4E => ShellKey.NewPage, _ => ShellKey.None };

    /// <summary>The web's G-then-letter sequences finish within this many milliseconds of the G (useShortcuts.ts SEQUENCE_TIMEOUT).</summary>
    public const int SequenceTimeoutMs = 1200;

    /// <summary>Whether a key starts a "G then letter" sequence (a plain G).</summary>
    public static bool StartsGoTo(bool ctrl, bool shift, bool alt, int vk) => !ctrl && !shift && !alt && vk == 0x47;

    /// <summary>The letter after G (the web's nav.* commands): T Today, M My Tasks, U Upcoming, E Team, A All tasks, C Calendar, N Notes, V Activity, R Trash, S Settings.</summary>
    public static ShellKey GoTo(bool ctrl, bool shift, bool alt, int vk) =>
        ctrl || shift || alt ? ShellKey.None : vk switch
        {
            0x54 => ShellKey.Today, 0x4D => ShellKey.MyTasks, 0x55 => ShellKey.Upcoming, 0x45 => ShellKey.Team, 0x41 => ShellKey.AllTasks,
            0x43 => ShellKey.Calendar, 0x4E => ShellKey.Notes, 0x56 => ShellKey.Activity, 0x52 => ShellKey.Trash, 0x53 => ShellKey.Settings, _ => ShellKey.None,
        };

    /// <summary>Where Ctrl+N puts the new page (the web's newPage): the section of the page that is open, else the first section of the notebook that is shown, else the first section there is.
    /// Null when there is no section at all.</summary>
    public static string? SectionForNewPage(IReadOnlyList<Notebook> notebooks, string? currentNotebookId, string? openPageId)
    {
        static Section? Find(IReadOnlyList<Section> list, string page)
        {
            foreach (var s in list)
            {
                if (s.Pages.Any(p => p.Id == page)) return s;
                if (Find(s.Children, page) is { } hit) return hit;
            }
            return null;
        }
        if (openPageId is not null)
            foreach (var n in notebooks) if (Find(n.Sections, openPageId) is { } s) return s.Id;
        var nb = notebooks.FirstOrDefault(n => n.Id == currentNotebookId && n.Sections.Count > 0) ?? notebooks.FirstOrDefault(n => n.Sections.Count > 0);
        return nb?.Sections[0].Id;
    }
}
