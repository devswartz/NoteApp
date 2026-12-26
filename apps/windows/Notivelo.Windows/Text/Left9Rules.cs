using Notivelo.Windows.Data;

namespace Notivelo.Windows.Text;

/// <summary>One command in the search palette's Actions group (the web's shell/commands.tsx). <paramref name="Keys"/> is the shortcut shown on the row, or null.</summary>
public sealed record PaletteCommand(string Id, string Title, string Group, string Icon, string? Keys = null, string Keywords = "");

/// <summary>left9: pure rules for the palette commands, Favourites, F6 region cycling, the About links and the title-bar colours (no WinUI: the unit tests compile this file).</summary>
public static class Left9Rules
{
    // ---- palette commands (the web's shell commands that the Windows app has) ----

    /// <summary>The commands the palette lists. New task / New page / New notebook need a workspace you can edit. <paramref name="place"/> is where the person is: "page" (Print is the page's),
    /// "tasks" (Print is the task view's) or anything else (no Print: Calendar and Settings don't print).</summary>
    public static IReadOnlyList<PaletteCommand> Commands(bool canEdit, string place)
    {
        var onPage = place == "page";
        var l = new List<PaletteCommand>
        {
            new("app.shortcuts", "Keyboard shortcuts", "General", "keyboard", "Ctrl+/"),
            new("app.feedback", "Send feedback", "General", "message-square", null, "bug idea suggestion report problem help contact"),
            new("app.sidebar", "Toggle sidebar", "General", "panel-left", null, "hide show panel"),
            new("app.theme", "Switch theme (light / dark / hybrid / system)", "General", "sun-moon", null, "dark mode appearance"),
            new("app.sync", "Sync now", "General", "rotate-cw", null, "offline reconnect send pending changes waiting refresh"),
            new("app.resync", "Refresh everything from the server", "General", "rotate-ccw", null, "sync reload offline resync"),
        };
        if (onPage || place == "tasks") l.Add(new("view.print", onPage ? "Print page…" : "Print this view…", onPage ? "Notes" : "General", "printer", "Ctrl+P", "pdf save paper" + (onPage ? "" : " tasks")));
        if (canEdit)
        {
            l.Add(new("tasks.new", "New task", "Create", "plus", "Q", "add todo quick"));
            l.Add(new("notebooks.new", "New notebook…", "Create", "book-plus", null, "template project personal meetings"));
            l.Add(new("pages.new", "New page", "Create", "file-plus", "Ctrl+N", "page note canvas"));
        }
        l.Add(new("nav.today", "Go to Today", "Navigation", "sun", "Ctrl+1"));
        l.Add(new("nav.my", "Go to My Tasks", "Navigation", "inbox", "Ctrl+3"));
        l.Add(new("nav.upcoming", "Go to Upcoming", "Navigation", "calendar-range", "Ctrl+2"));
        l.Add(new("nav.team", "Go to Team", "Navigation", "users-round", "Ctrl+4"));
        l.Add(new("nav.all", "Go to All tasks", "Navigation", "list-checks", "Ctrl+5"));
        l.Add(new("nav.calendar", "Go to Calendar", "Navigation", "calendar-days", "Ctrl+6"));
        l.Add(new("nav.notes", "Go to Notes", "Navigation", "notebook-text", "Ctrl+8"));
        l.Add(new("nav.activity", "Go to Activity", "Navigation", "activity"));
        l.Add(new("nav.trash", "Go to Trash", "Navigation", "trash"));
        l.Add(new("nav.settings", "Go to Settings", "Navigation", "settings", "Ctrl+,"));
        l.Add(new("nav.workspaceSettings", "Go to Workspace settings", "Navigation", "settings", null, "members teams tags general invite"));
        return l;
    }

    /// <summary>The commands that match a typed query (every word is in the title, group or keywords, as the web does); all of them when the query is empty.</summary>
    public static IReadOnlyList<PaletteCommand> Match(IReadOnlyList<PaletteCommand> all, string query)
    {
        var words = query.Trim().ToLowerInvariant().Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (words.Length == 0) return all;
        return all.Where(c => { var hay = (c.Title + " " + c.Group + " " + c.Keywords).ToLowerInvariant(); return words.All(hay.Contains); }).ToList();
    }

    /// <summary>Ctrl+Enter in the palette completes or reopens the highlighted task and leaves the palette open (the web's CommandPalette <c>alt</c>);
    /// on any other line, and on a task that cannot be changed, Enter with or without Ctrl opens it.</summary>
    public static bool EnterTogglesTask(bool ctrl, bool isTask, bool editable) => ctrl && isTask && editable;

    /// <summary>The palette's foot line (the web's, with Ctrl for its Mod key).</summary>
    public const string PaletteHint = "↑↓ navigate · ↵ open · Ctrl+↵ complete task · esc close";

    /// <summary>The next theme of "Switch theme" (the web's cycleTheme order: light, dark, hybrid, system).</summary>
    public static ThemeMode NextTheme(ThemeMode m) => m switch { ThemeMode.Light => ThemeMode.Dark, ThemeMode.Dark => ThemeMode.Hybrid, ThemeMode.Hybrid => ThemeMode.System, _ => ThemeMode.Light };

    // ---- Favourites (pinned pages: one list on this device, across workspaces) ----

    /// <summary>The list with the page added at the end, or removed when it was there.</summary>
    /// <summary>With nothing pinned, a drag of a page (not one already in the Favourites) shows "Drop a page here to pin it".</summary>
    public static bool OffersPinHint(bool draggingPage, bool fromFavourites) => draggingPage && !fromFavourites;

    /// <summary>A row dragged out of Favourites never moves the page in the tree: it only reorders Favourites (the web's treeDnd: a
    /// favourite's drag carries no tree payload).</summary>
    public static bool MovesInTree(bool fromFavourites) => !fromFavourites;

    public static List<string> ToggleFavourite(IEnumerable<string> list, string pageId)
    {
        var l = list.ToList();
        if (!l.Remove(pageId)) l.Add(pageId);
        return l;
    }

    /// <summary>The page one place up (-1) or down (+1) in the list; the same list when it can't move.</summary>
    /// <summary>A page dropped on the Favourites (the web's favourites drop target): before or after <paramref name="targetId"/>, or at the end when there is no target
    /// (the group's heading) or it isn't in the list. A page already pinned moves; a new one is added.</summary>
    public static List<string> PlaceFavourite(IEnumerable<string> list, string pageId, string? targetId, bool after)
    {
        if (pageId == targetId) return list.ToList();
        var l = list.Where(x => x != pageId).ToList();
        var i = targetId is null ? -1 : l.IndexOf(targetId);
        l.Insert(i < 0 ? l.Count : after ? i + 1 : i, pageId);
        return l;
    }

    /// <summary>The pages panel's sort (the web's pageSort): "title" by title ("Untitled" for none, in the user's language order), "updated" by the order of
    /// <paramref name="lastEdited"/> (newest first; pages not in it keep their order after those), else the section's own (manual) order.</summary>
    public static IReadOnlyList<PageSummary> SortPages(IReadOnlyList<PageSummary> pages, string sort, IReadOnlyList<string> lastEdited)
    {
        static string Title(PageSummary p) => p.Title.Length == 0 ? "Untitled" : p.Title;
        if (sort == "title") return pages.OrderBy(Title, StringComparer.CurrentCultureIgnoreCase).ToList();
        if (sort != "updated") return pages;
        var rank = lastEdited.Select((id, i) => (id, i)).GroupBy(x => x.id).ToDictionary(g => g.Key, g => g.First().i);
        return pages.Select((p, i) => (p, i)).OrderBy(x => rank.TryGetValue(x.p.Id, out var r) ? r : int.MaxValue).ThenBy(x => x.i).Select(x => x.p).ToList();
    }

    public static List<string> MoveFavourite(IEnumerable<string> list, string pageId, int step)
    {
        var l = list.ToList();
        var i = l.IndexOf(pageId);
        var j = i + step;
        if (i < 0 || j < 0 || j >= l.Count) return l;
        (l[i], l[j]) = (l[j], l[i]);
        return l;
    }

    /// <summary>The pinned pages that still exist, in the pinned order (a deleted or moved-away page just stops showing).</summary>
    public static List<string> LiveFavourites(IEnumerable<string> list, IReadOnlySet<string> existing) => list.Where(existing.Contains).Distinct().ToList();

    // ---- Recent (the pages last opened on this device, newest first: the web's sidebar recents) ----

    /// <summary>This many opened pages are remembered (the web's RECENT_MAX); the group shows <see cref="RecentShown"/>.</summary>
    public const int RecentKept = 8;
    public const int RecentShown = 5;

    /// <summary><paramref name="visited"/> with <paramref name="id"/> opened just now: first, once, the oldest dropped.</summary>
    public static List<string> Visit(IReadOnlyList<string> visited, string id) =>
        visited.Count > 0 && visited[0] == id ? visited.ToList() : visited.Where(x => x != id).Prepend(id).Take(RecentKept).ToList();

    /// <summary>The Recent group's pages: the last opened that still exist, without the favourites and the page that is open (the web's NotesPanel).</summary>
    public static List<string> RecentRows(IEnumerable<string> visited, IReadOnlySet<string> favourites, string? openPageId, Func<string, bool> exists) =>
        visited.Where(id => id != openPageId && !favourites.Contains(id) && exists(id)).Distinct().Take(RecentShown).ToList();

    // ---- create page from a link ----

    /// <summary>The section a page is in (any depth, any notebook), or null when the page isn't in the tree: then "Create" is not offered, as on the web.</summary>
    public static string? SectionOfPage(IEnumerable<Notebook> notebooks, string pageId)
    {
        static string? Find(Section s, string id) => s.Pages.Any(p => p.Id == id) ? s.Id : s.Children.Select(c => Find(c, id)).FirstOrDefault(x => x is not null);
        return notebooks.SelectMany(n => n.Sections).Select(s => Find(s, pageId)).FirstOrDefault(x => x is not null);
    }

    /// <summary>The section the panes must stay on when the open page is dragged to another section (the one it came from: the user is organising that
    /// one, and the page stays open), or null when nothing is to be held. The web's <c>pinIfOpenMoved</c>.</summary>
    public static string? KeepSection(string movedId, string? openPageId, string? from, string? to) =>
        movedId == openPageId && from is not null && to is not null && from != to ? from : null;

    /// <summary>The same for a move of several pages (a drag of picked pages, "Move to…"): held when the open page is one of them.</summary>
    public static string? KeepSection(IEnumerable<string> movedIds, string? openPageId, string? from, string? to) =>
        openPageId is not null && movedIds.Contains(openPageId) ? KeepSection(openPageId, openPageId, from, to) : null;

    // ---- F6 region cycling (the web's useF6Regions) ----

    /// <summary>The next region index from <paramref name="current"/> (-1: none has the focus). Forward from none gives the first, back gives the last.</summary>
    public static int NextRegion(int count, int current, bool back)
    {
        if (count <= 0) return -1;
        if (current < 0) return back ? count - 1 : 0;
        return (current + (back ? -1 : 1) + count) % count;
    }

    // ---- About: Privacy, Terms and Support ----

    /// <summary>The address of a public page ("privacy", "terms", "support") on the server in use. <paramref name="server"/> is the host the app shows (or null in the offline sample,
    /// which points at the public site); a local development server (127.0.0.1, localhost) is plain http.</summary>
    public static string LegalUrl(string? server, string doc)
    {
        var s = (server ?? "").Trim().TrimEnd('/');
        if (s.Length == 0) s = "https://app.notiveloapp.com";
        else if (!s.Contains("://")) s = (s.StartsWith("127.0.0.1") || s.StartsWith("localhost") ? "http://" : "https://") + s;
        return s + "/" + doc;
    }

    // ---- window title bar ----

    /// <summary>The colours of the window's title bar: 0xRRGGBB each. The title bar is the sidebar's colour in the theme the chrome is shown in (Hybrid and Dark are dark).</summary>
    public sealed record TitleBarColours(uint Back, uint Fore, uint ForeInactive, uint Hover, uint Pressed);

    public static TitleBarColours TitleBar(bool lightChrome) => lightChrome
        ? new(0xF7F7F8, 0x1F1F23, 0x686871, 0xE7E7EA, 0xD4D4D8)
        : new(0x141416, 0xECECEF, 0x9D9DA6, 0x2C2C32, 0x3A3A42);
}
