using System.Text.Json;

namespace Notivelo.Windows.Data;

/// <summary>Small per-user settings in %LOCALAPPDATA%\Notivelo\settings.json (works packaged and unpackaged): the server choice and
/// the last workspace per server. No secrets here; the refresh token lives in the Credential Locker.</summary>
internal static class AppSettings
{
    private sealed class Data
    {
        public bool Staging { get; set; }
        public Dictionary<string, string> Workspaces { get; set; } = new();
        public uint? PenColor { get; set; }
        public float? PenWidth { get; set; }
        public uint? HighlighterColor { get; set; }
        public float? HighlighterWidth { get; set; }
        /// <summary>The Calendar's view, kept on this device (the server stores no calendar filters): week or month, everyone's tasks or yours, the status select (0 open, 1 completed, 2 all).</summary>
        public bool CalendarWeek { get; set; }
        public bool CalendarEveryone { get; set; }
        public int CalendarStatus { get; set; }
        /// <summary>The Calendar ribbon's Tags filter (tasks with any of these tags) and Team filter (a team id, or "none"; a team includes its subteams).</summary>
        public List<string> CalendarTags { get; set; } = new();
        public List<string> SearchWorkspaces { get; set; } = new();
        public string? CalendarTeam { get; set; }
        /// <summary>Pages whose "Show completed tasks" is off (the note's Task menu), on this device.</summary>
        public List<string> HideDoneTasks { get; set; } = new();
        /// <summary>Appearance, per device: the theme (hybrid, light, dark, system) and the accent colour key (blue ...).</summary>
        public string? Theme { get; set; }
        public string? Accent { get; set; }
        /// <summary>The task views' filters, sort and group, per view (a JSON <c>TaskViewState</c> each): kept on this device, the server stores none.</summary>
        public Dictionary<string, string> TaskViews { get; set; } = new();
        /// <summary>The Tasks lists' manual orders kept on this device (task ids): built-in views by "ws:&lt;workspace&gt;:&lt;base&gt;", saved views the person may not change
        /// by "view:&lt;id&gt;".</summary>
        public Dictionary<string, List<string>> TaskOrders { get; set; } = new();
        /// <summary>The user last signed in per server (JSON of <c>OfflineStart.Kept</c>), so a cold start without network can open the shell from the stored data.</summary>
        public Dictionary<string, string> LastUsers { get; set; } = new();
        /// <summary>Favourites (pinned pages), in order: one list on this device across every workspace (under <see cref="DeviceFavourites"/>), as the web keeps
        /// them in the browser. Older versions kept one list per workspace id: those are read into the one list, and dropped at the next change.</summary>
        public Dictionary<string, List<string>> Favourites { get; set; } = new();
        /// <summary>The pages last opened on this device, newest first (the sidebar's Recent group), as the web keeps them in the browser.</summary>
        public List<string> RecentPages { get; set; } = new();
        /// <summary>Sections folded in the sidebar tree, per account and workspace ("&lt;user&gt;|&lt;workspace&gt;" → section ids), and the workspaces folded in the
        /// notebook dropdown per account: kept on this device, as the web keeps its tree's collapsed nodes in the browser.</summary>
        public Dictionary<string, List<string>> CollapsedSections { get; set; } = new();
        public Dictionary<string, List<string>> FoldedWorkspaces { get; set; } = new();
        /// <summary>View > Full width (native only, per device): the page's wide boxes use the window's width instead of the fixed 819 pt.</summary>
        public bool FullWidth { get; set; }
        /// <summary>Appearance › "Show pages in a separate panel" turned off (it is on by default).</summary>
        public bool NoPagesPanel { get; set; }
        /// <summary>The notes sidebar's and the pages panel's widths, dragged on their right edge (the web's sidebarState width / pagesWidth); null: the default.</summary>
        public double? SidebarWidth { get; set; }
        public double? PagesWidth { get; set; }
        /// <summary>The page menu's "Print page colour" (per device, off by default; the web's printPageColour): Print fills the paper with the page's colour.</summary>
        public bool PrintPageColour { get; set; }
        /// <summary>The pages panel's sort: "manual" (default), "title" or "updated" (the web's pageSort).</summary>
        public string? PageSort { get; set; }
        /// <summary>The missed-mention notice's "last shown" instant (an ISO <c>createdAt</c>) per server and account (MentionCatchUpRules.MarkerKey), on this device.</summary>
        public Dictionary<string, string> MentionSeen { get; set; } = new();
        /// <summary>Catch up's return toast: per server and account, when the window was last in front (ISO), so a return after 8 h away (or a start) is known.</summary>
        public Dictionary<string, string> LastActive { get; set; } = new();
        /// <summary>Where the app reopens (OpeningRules), on this device: the last main area ("notes", "tasks", "calendar"), the last Tasks view (a TaskViewKind name;
        /// its filters, search, group and sort are in <see cref="TaskViews"/>), the last notebook and page, and the page last open in each notebook (notebook id → page id).</summary>
        public string? LastArea { get; set; }
        public string? LastTaskView { get; set; }
        public string? LastNotebook { get; set; }
        public string? LastPage { get; set; }
        public Dictionary<string, string> NotebookPages { get; set; } = new();
        /// <summary>The same, per account (account id → <see cref="Place"/>): where each person left off on this device. The flat fields above are what older
        /// versions kept for the whole device; the first account seen after the update starts from them.</summary>
        public Dictionary<string, Place> Places { get; set; } = new();
        /// <summary>Settings › Opening › "When opening a notebook": "last" (default), "overview" or "first".</summary>
        public string? NotebookOpening { get; set; }
        /// <summary>The place last visited in each workspace, per account (the core's ws_memory JSON, the web's wsMem shape).</summary>
        public string? WorkspaceMemory { get; set; }
        /// <summary>The one-time "Welcome to the new Notivelo" sheet (2.0) was dismissed on this device (WelcomeRules).</summary>
        public bool WelcomeDismissed { get; set; }
        /// <summary>Servers whose sign-in import from the old Tauri app is settled (SignInImport): it worked or was rejected, or the person signed in here.</summary>
        public List<string> ImportSettled { get; set; } = new();
        /// <summary>The one-time "You're signed in. You can uninstall the old Notivelo app." hint is still to show (set by a successful import).</summary>
        public bool ImportHintPending { get; set; }
        /// <summary>The rescue of the old Tauri app's unsynced page edits (TauriRescue) has settled every page it found.</summary>
        public bool TauriRescueDone { get; set; }
        /// <summary>Launches that ran the rescue so far (it gives up after <see cref="TauriRescueRules.MaxRuns"/>).</summary>
        public int TauriRescueRuns { get; set; }
        /// <summary>An invite link waiting to finish (InviteRules): kept across restarts and the whole sign-up and confirmation.</summary>
        public string? InviteToken { get; set; }
        public string? InviteProof { get; set; }
        public string? InviteWorkspace { get; set; }
        public string? InviteEmail { get; set; }
    }

    private static readonly object Gate = new();
    private static Data? _data;

    /// <summary>NOTIVELO_DATA_DIR in a test mode (NOTIVELO_SOURCE set), else null. With it nothing of the PC user's Notivelo is read or written: the folder is the
    /// test's (<see cref="Folder"/>) and the Credential Locker is left alone (CredentialStore).</summary>
    public static string? TestFolder => TestFolderFor(Environment.GetEnvironmentVariable("NOTIVELO_SOURCE"), Environment.GetEnvironmentVariable("NOTIVELO_DATA_DIR"));

    internal static string? TestFolderFor(string? source, string? dir) => !string.IsNullOrEmpty(source) && !string.IsNullOrEmpty(dir) ? dir : null;

    /// <summary>The app's local data (settings, the offline store, WebView2's profile). A test mode (NOTIVELO_SOURCE set) can be given its own folder with NOTIVELO_DATA_DIR, so a UI test never touches the
    /// data of a real Notivelo on the same PC; the real app ignores it.</summary>
    public static string Folder
    {
        get
        {
            if (TestFolder is { } test)
            {
                Directory.CreateDirectory(test);
                return test;
            }
#if NV_LINUX
            var dir = Notivelo.Linux.LinuxPaths.DataDir;   // $XDG_DATA_HOME/notivelo, the same folder as the rest of the Linux app
#else
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Notivelo");
#endif
            Directory.CreateDirectory(dir);
            return dir;
        }
    }

    /// <summary>BDD mode keeps the settings in the scenario's state folder (NV_BDD_STATE_DIR), so a restart with the same folder finds them.</summary>
    private static string FilePath => Path.Combine(BddHooks.StateDir ?? Folder, "settings.json");

    /// <summary>The offline sample mode (NOTIVELO_SOURCE=offline, the UI tests and look shots) starts from defaults and keeps its changes in memory only.</summary>
    private static bool Memory => Environment.GetEnvironmentVariable("NOTIVELO_SOURCE") == "offline" || (BddHooks.On && BddHooks.StateDir is null);

    private static Data Load()
    {
        lock (Gate)
        {
            if (_data is not null) return _data;
            if (!Memory) try { _data = JsonSerializer.Deserialize<Data>(File.ReadAllText(FilePath)); } catch { }
            return _data ??= new Data();
        }
    }

    private static void Save()
    {
        if (Memory) return;
        lock (Gate) { try { File.WriteAllText(FilePath, JsonSerializer.Serialize(_data)); } catch { } }
    }

    /// <summary>View > Full width, one source of truth: the ribbon's pressed state and Settings > Appearance both follow <see cref="FullWidthChanged"/>.</summary>
    public static bool FullWidth { get => Load().FullWidth; set { var was = Load().FullWidth; Load().FullWidth = value; Save(); if (was != value) FullWidthChanged?.Invoke(); } }

    public static event Action? FullWidthChanged;

    /// <summary>"Print page colour" in the page menu: kept on this device; Print and Ctrl+P follow it (Mac audit 71).</summary>
    public static bool PrintPageColour { get => Load().PrintPageColour; set { Load().PrintPageColour = value; Save(); } }

    /// <summary>Settings › Appearance › "Show pages in a separate panel" (per device, on by default): from 1200 wide the sidebar lists the sections, and a second panel
    /// the pages of the open section (the web's NotesPanel).</summary>
    public static bool PagesPanel { get => !Load().NoPagesPanel; set { if (Load().NoPagesPanel == !value) return; Load().NoPagesPanel = !value; Save(); PagesPanelChanged?.Invoke(); } }

    public static event Action? PagesPanelChanged;

    /// <summary>The panel widths (per device; the shell clamps them to the web's ranges). Set them when a drag ends, not on every move: each set writes the file.</summary>
    public static double? SidebarWidth { get => Load().SidebarWidth; set { if (Load().SidebarWidth == value) return; Load().SidebarWidth = value; Save(); } }
    public static double? PagesWidth { get => Load().PagesWidth; set { if (Load().PagesWidth == value) return; Load().PagesWidth = value; Save(); } }

    public static string PageSort { get => Load().PageSort ?? "manual"; set { if (Load().PageSort == value) return; Load().PageSort = value; Save(); } }

    /// <summary>The invite link waiting to finish (sign-up, confirmation, then opening its workspace), or null.</summary>
    public static Notivelo.Windows.Text.PendingInvite? PendingInvite
    {
        get { var d = Load(); return string.IsNullOrEmpty(d.InviteToken) ? null : new(d.InviteToken, d.InviteProof, d.InviteWorkspace, d.InviteEmail); }
        set { var d = Load(); d.InviteToken = value?.Token; d.InviteProof = value?.Proof; d.InviteWorkspace = value?.WorkspaceId; d.InviteEmail = value?.Email; Save(); }
    }

    public static bool Staging { get => Load().Staging; set { Load().Staging = value; Save(); } }

    /// <summary>Pages whose completed task lines are hidden (the Task menu's "Show completed tasks", off).</summary>
    public static IReadOnlyList<string> HideDoneTasks => Load().HideDoneTasks;

    public static void SetHideDoneTasks(string page, bool hide)
    {
        var l = Load().HideDoneTasks;
        l.Remove(page);
        if (hide) l.Add(page);
        Save();
    }

    public static uint? PenColor { get => Load().PenColor; set { Load().PenColor = value; Save(); } }
    public static float? PenWidth { get => Load().PenWidth; set { Load().PenWidth = value; Save(); } }
    public static uint? HighlighterColor { get => Load().HighlighterColor; set { Load().HighlighterColor = value; Save(); } }
    public static float? HighlighterWidth { get => Load().HighlighterWidth; set { Load().HighlighterWidth = value; Save(); } }

    public static bool CalendarWeek { get => Load().CalendarWeek; set { Load().CalendarWeek = value; Save(); } }
    public static bool CalendarEveryone { get => Load().CalendarEveryone; set { Load().CalendarEveryone = value; Save(); } }
    /// <summary>The search palette's workspace chips (empty: every workspace), kept on this device like web's noteapp.searchWsFilter.</summary>
    public static IReadOnlyList<string> SearchWorkspaces { get => Load().SearchWorkspaces; set { Load().SearchWorkspaces = value.ToList(); Save(); } }
    public static IReadOnlyList<string> CalendarTags { get => Load().CalendarTags; set { Load().CalendarTags = value.ToList(); Save(); } }
    public static string? CalendarTeam { get => Load().CalendarTeam; set { Load().CalendarTeam = value; Save(); } }
    public static int CalendarStatus { get => Load().CalendarStatus; set { Load().CalendarStatus = value; Save(); } }

    public static string? Theme { get => Load().Theme; set { Load().Theme = value; Save(); } }
    public static string? Accent { get => Load().Accent; set { Load().Accent = value; Save(); } }

    public static string? TaskView(string view) => Mine.TaskViews.GetValueOrDefault(view);
    public static void SetTaskView(string view, string json) { Mine.TaskViews[view] = json; Save(); }

    public static List<string>? TaskOrder(string key) => Load().TaskOrders.TryGetValue(key, out var l) ? new List<string>(l) : null;
    public static void SetTaskOrder(string key, IEnumerable<string> ids) { Load().TaskOrders[key] = ids.ToList(); Save(); }

    public static string? LastUser(string server) => Load().LastUsers.GetValueOrDefault(server);
    public static void SetLastUser(string server, string json) { Load().LastUsers[server] = json; Save(); }
    public static void ClearLastUser(string server) { if (Load().LastUsers.Remove(server)) Save(); }

    /// <summary>The key of the device's one list of favourites in <c>Favourites</c> (no workspace id is "*").</summary>
    public const string DeviceFavourites = "*";
    /// <summary>The favourites of the device: its one list first, then what older versions kept per workspace (in key order), each page once.</summary>
    public static List<string> MergedFavourites(IReadOnlyDictionary<string, List<string>> stored)
    {
        var keys = stored.Keys.Where(k => k != DeviceFavourites).OrderBy(k => k, StringComparer.Ordinal).Prepend(DeviceFavourites);
        return keys.SelectMany(k => stored.TryGetValue(k, out var l) ? l : Enumerable.Empty<string>()).Distinct().ToList();
    }
    public static List<string> Favourites() => MergedFavourites(Load().Favourites);
    public static List<string> RecentPages() => new(Load().RecentPages);
    public static void SetRecentPages(List<string> pages) { Load().RecentPages = pages; Save(); }
    /// <summary>The sidebar sections folded by this account in this workspace.</summary>
    public static HashSet<string> CollapsedSections(string user, string workspaceId) =>
        Load().CollapsedSections.TryGetValue(user + "|" + workspaceId, out var l) ? new HashSet<string>(l) : new HashSet<string>();
    public static void SetCollapsedSections(string user, string workspaceId, IEnumerable<string> ids)
    {
        var key = user + "|" + workspaceId;
        var list = ids.OrderBy(x => x, StringComparer.Ordinal).ToList();
        if (list.Count == 0) Load().CollapsedSections.Remove(key); else Load().CollapsedSections[key] = list;
        Save();
    }

    /// <summary>The workspaces this account folded in the notebook dropdown.</summary>
    public static HashSet<string> FoldedWorkspaces(string user) =>
        Load().FoldedWorkspaces.TryGetValue(user, out var l) ? new HashSet<string>(l) : new HashSet<string>();
    public static void SetFoldedWorkspaces(string user, IEnumerable<string> ids)
    {
        var list = ids.OrderBy(x => x, StringComparer.Ordinal).ToList();
        if (list.Count == 0) Load().FoldedWorkspaces.Remove(user); else Load().FoldedWorkspaces[user] = list;
        Save();
    }

    public static void SetFavourites(List<string> pages) { var all = Load().Favourites; all.Clear(); if (pages.Count > 0) all[DeviceFavourites] = pages; Save(); }

    public static string? MentionSeen(string key) => Load().MentionSeen.GetValueOrDefault(key);
    public static void SetMentionSeen(string key, string iso) { Load().MentionSeen[key] = iso; Save(); }
    public static string? LastActive(string key) => Load().LastActive.GetValueOrDefault(key);
    public static void SetLastActive(string key, string iso) { Load().LastActive[key] = iso; Save(); }

    // ---- where the app reopens (written only when it changes: the shell sets these on every redraw) ----

    /// <summary>Where one account left off on this device: the main area, the Tasks view (and the saved view open on it, with each view's filters, search, group
    /// and sort), the notebook and page, and the page last open in each notebook (so per workspace: a notebook is in one). The Tasks view is not split further by
    /// workspace: it spans the workspaces picked in its chips, and opening a page in another workspace must not change where Tasks reopens.</summary>
    public sealed class Place
    {
        public string? LastArea { get; set; }
        public string? LastTaskView { get; set; }
        public string? LastSavedView { get; set; }
        public string? LastNotebook { get; set; }
        public string? LastPage { get; set; }
        public Dictionary<string, string> NotebookPages { get; set; } = new();
        public Dictionary<string, string> TaskViews { get; set; } = new();
        /// <summary>The page last open in each section (section id → page id): a click on a section opens it (the web's navState lastPage).</summary>
        public Dictionary<string, string> SectionPages { get; set; } = new();
    }

    /// <summary>The signed-in account (set by the shell when it starts): the <see cref="Place"/> read and written ("" when no account is known: the sample data).</summary>
    public static string Account { get; set; } = "";

    private static Place Mine
    {
        get
        {
            var d = Load();
            if (d.Places.TryGetValue(Account, out var p)) return p;
            // the first account after the update starts from what the device kept for everyone
            p = d.Places.Count == 0
                ? new Place { LastArea = d.LastArea, LastTaskView = d.LastTaskView, LastNotebook = d.LastNotebook, LastPage = d.LastPage, NotebookPages = new(d.NotebookPages), TaskViews = new(d.TaskViews) }
                : new Place();
            d.Places[Account] = p;
            return p;
        }
    }

    public static string? LastArea { get => Mine.LastArea; set { var m = Mine; if (m.LastArea != value) { m.LastArea = value; Save(); } } }
    public static string? LastTaskView { get => Mine.LastTaskView; set { var m = Mine; if (m.LastTaskView != value) { m.LastTaskView = value; Save(); } } }
    /// <summary>The saved view open on All tasks (null: none), so it reopens after a restart.</summary>
    public static string? LastSavedView { get => Mine.LastSavedView; set { var m = Mine; if (m.LastSavedView != value) { m.LastSavedView = value; Save(); } } }
    public static string? LastNotebook { get => Mine.LastNotebook; set { var m = Mine; if (m.LastNotebook != value) { m.LastNotebook = value; Save(); } } }
    public static string? LastPage { get => Mine.LastPage; set { var m = Mine; if (m.LastPage != value) { m.LastPage = value; Save(); } } }
    public static string? NotebookPage(string notebookId) => Mine.NotebookPages.GetValueOrDefault(notebookId);
    public static string? SectionPage(string sectionId) => Mine.SectionPages.GetValueOrDefault(sectionId);
    public static void SetSectionPage(string sectionId, string pageId)
    {
        var d = Mine.SectionPages;
        if (d.TryGetValue(sectionId, out var was) && was == pageId) return;
        d[sectionId] = pageId;
        Save();
    }
    public static void SetNotebookPage(string notebookId, string pageId)
    {
        var d = Mine.NotebookPages;
        if (d.TryGetValue(notebookId, out var was) && was == pageId) return;
        d[notebookId] = pageId;
        Save();
    }
    public static string? WorkspaceMemory { get => Load().WorkspaceMemory; set { Load().WorkspaceMemory = value; Save(); } }
    public static string? NotebookOpening { get => Load().NotebookOpening; set { Load().NotebookOpening = value; Save(); } }
    public static bool WelcomeDismissed { get => Load().WelcomeDismissed; set { Load().WelcomeDismissed = value; Save(); } }
    public static bool ImportSettled(string server) => Load().ImportSettled.Contains(server);
    public static void SettleImport(string server) { if (ImportSettled(server)) return; Load().ImportSettled.Add(server); Save(); }
    public static bool ImportHintPending { get => Load().ImportHintPending; set { if (Load().ImportHintPending != value) { Load().ImportHintPending = value; Save(); } } }
    public static bool TauriRescueDone { get => Load().TauriRescueDone; set { if (Load().TauriRescueDone != value) { Load().TauriRescueDone = value; Save(); } } }
    public static int TauriRescueRuns { get => Load().TauriRescueRuns; set { if (Load().TauriRescueRuns != value) { Load().TauriRescueRuns = value; Save(); } } }

    public static string? Workspace(string server) => Load().Workspaces.GetValueOrDefault(server);

    public static void SetWorkspace(string server, string id) { Load().Workspaces[server] = id; Save(); }
}
