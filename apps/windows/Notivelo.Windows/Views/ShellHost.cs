using Microsoft.UI.Xaml;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Views;

/// <summary>What the shell's views share: the data source, the overlay layer, and the ways to open a page, a task, search or the Trash.</summary>
internal sealed class ShellHost
{
    public INotesSource Source { get; }
    public OverlayHost Overlay { get; }
    public Action<string> OpenPage { get; set; } = _ => { };
    public Action<string> OpenTask { get; set; } = _ => { };
    public Action OpenSearch { get; set; } = () => { };
    public Action OpenTrash { get; set; } = () => { };
    public Action<QuickAddDialog.Seed?> OpenQuickAdd { get; set; } = _ => { };
    public Action OpenSettings { get; set; } = () => { };
    /// <summary>Open Settings on a section ("ws-general", "ws-teams", "ws-tags", "ws-activity", ...).</summary>
    public Action<string> OpenSettingsAt { get; set; } = _ => { };
    public Action OpenShortcuts { get; set; } = () => { };
    /// <summary>"Send feedback": the dialog (the shortcut sheet's Help group, Settings > About, the account menu).</summary>
    public Action OpenFeedback { get; set; } = () => { };
    /// <summary>Run a palette command by id (<see cref="Notivelo.Windows.Text.Left9Rules.Commands"/>): the shell does what the id says.</summary>
    public Action<string> RunCommand { get; set; } = _ => { };
    /// <summary>Where the person is: "page", "tasks" or "other" (Calendar, Settings), which decides the palette's Print command.</summary>
    public Func<string> Place { get; set; } = () => "other";
    /// <summary>Raised when the favourites change, so the sidebar draws them again.</summary>
    public event Action? FavouritesChanged;
    /// <summary>Raised when a sidebar drag starts or ends (the tree and the pages panel are two instances): the empty Favourites group shows or hides.</summary>
    public event Action? PageDragChanged;
    public void RaisePageDragChanged() => PageDragChanged?.Invoke();
    /// <summary>The pages picked in the page list with Ctrl-click and Shift-click (PageSelectRules; the tree and the pages panel share it). Empty: just the open page.</summary>
    public PageSelectRules.Selection PageSel { get; private set; } = PageSelectRules.Selection.None;
    /// <summary>Raised when the picked pages change, so both lists draw them again.</summary>
    public event Action? PageSelChanged;
    public void SetPageSel(PageSelectRules.Selection sel)
    {
        if (sel.Ids.SequenceEqual(PageSel.Ids) && sel.Anchor == PageSel.Anchor) return;
        var shown = sel.Ids.Count > 0 || PageSel.Ids.Count > 0;
        PageSel = sel;
        if (shown) PageSelChanged?.Invoke();
    }
    public void ClearPageSel() => SetPageSel(PageSelectRules.Selection.None);
    /// <summary>The page that is open (null: none).</summary>
    public Func<string?> OpenPageId { get; set; } = () => null;
    /// <summary>The open page is being moved to another section (a drag, "Move to…", several picked pages): the shell keeps the panes on this one, its
    /// source (the web's pinIfOpenMoved, called by every move as there).</summary>
    public event Action<string>? SectionKept;
    /// <summary>Called by every page move before it is made, with the pages moving and the section they go to.</summary>
    internal void KeepSectionOf(IEnumerable<string> movedPages, string? toSection)
    {
        if (OpenPageId() is { } open && Left9Rules.KeepSection(movedPages, open, Left9Rules.SectionOfPage(Source.Notebooks, open), toSection) is { } from) SectionKept?.Invoke(from);
    }
    public TreeActions Tree { get; }
    public InboxState Inbox { get; }
    /// <summary>Catch up: the bell's second tab and the follow levels (never part of the bell's badge or the taskbar badge).</summary>
    public CatchUpState CatchUp { get; }
    /// <summary>Open the bell's panel on a tab (the return toast; Follow ▸ "Catch up on this notebook" passes the notebook as the scope).</summary>
    public Action<BellTabKind, string?> OpenBell { get; set; } = (_, _) => { };

    /// <summary>The pinned pages, in order: one list on this device, across every workspace (the web's favs).</summary>
    public List<string> Favourites() => AppSettings.Favourites();

    public void SetFavourites(List<string> pages)
    {
        AppSettings.SetFavourites(pages);
        FavouritesChanged?.Invoke();
    }

    /// <summary>The server the app is signed in to (null in the offline sample): "Copy link" builds a page's web address on it.</summary>
    public string? Server { get; init; }

    public ShellHost(INotesSource source, OverlayHost overlay)
    {
        Source = source; Overlay = overlay;
        Tree = new TreeActions(this);
        Inbox = new InboxState(source);
        CatchUp = new CatchUpState(source);
    }

    /// <summary>A short notice; with <paramref name="undo"/> it has an Undo button (the web's and Apple's toast with Undo) and stays a little longer.</summary>
    public void Toast(string text, bool error = false, Action? undo = null)
    {
        Microsoft.UI.Xaml.Media.Brush B(string k) => ThemeBrushes.Get(k, Overlay);
        Overlay.Toast(text, error ? B("Danger") : B("Text"), B("BgElevated"), B("Border"), undo, B("Accent"));
    }

    /// <summary>A notice with an action button other than Undo (the missed-mention notice's Open); with <paramref name="second"/> a second, quieter one (the return toast's "Don't show again").</summary>
    public void Toast(string text, string actionLabel, Action action, (string Label, Action Run)? second = null, TimeSpan? stay = null)
    {
        Microsoft.UI.Xaml.Media.Brush B(string k) => ThemeBrushes.Get(k, Overlay);
        Overlay.Toast(text, B("Text"), B("BgElevated"), B("Border"), action, B("Accent"), actionLabel, second, B("TextMuted"), stay is { } d ? System.Threading.Tasks.Task.Delay(d) : null);
    }

    /// <summary>The bell's inbox was opened (the missed-mention notice's marker moves to now).</summary>
    public Action InboxOpened { get; set; } = () => { };

    /// <summary>Open a saved task view: All tasks with its filters, sort and group.</summary>
    public Action<SavedView> OpenSavedView { get; set; } = _ => { };
    /// <summary>The note's Task menu "Open in Tasks": All tasks filtered to this page (a removable Page filter).</summary>
    public Action<string> OpenTasksForPage { get; set; } = _ => { };
    /// <summary>"New view": All tasks from a clean slate, to build the filters and save them.</summary>
    public Action NewTasksView { get; set; } = () => { };
    /// <summary>"Save view": name the filters of All tasks as a view.</summary>
    public Action SaveTasksView { get; set; } = () => { };
    /// <summary>The conditions of the Tasks view on screen (what a saved view stores, what the sidebar compares with).</summary>
    public Func<TaskViewState?> TasksState { get; set; } = () => null;
    /// <summary>The saved view the Tasks list is showing (null: none).</summary>
    public Func<SavedView?> TasksShownView { get; set; } = () => null;
    /// <summary>The outline of the page on screen (its headings in reading order), for the ribbon, the right-edge bars and the tests.</summary>
    public Func<IReadOnlyList<Notivelo.Windows.Text.OutlineEntry>> PageOutline { get; set; } = () => Array.Empty<Notivelo.Windows.Text.OutlineEntry>();
}

/// <summary>Create, rename, duplicate, move and delete on notebooks, sections and pages, through the source's tree calls (the core's, as Apple's TreeActions).
/// The menus are LOOK 4.9's: notebook options, section options, page options.</summary>
internal sealed partial class TreeActions
{
    private readonly ShellHost _h;
    public TreeActions(ShellHost host) => _h = host;
    private INotesSource S => _h.Source;
    private OverlayHost O => _h.Overlay;

    private async Task<string?> Run(Task<TreeResult> work, Action<TreeResult>? ok = null)
    {
        var r = await work;
        if (!r.Ok) return r.Error;
        ok?.Invoke(r);
        if (r.Note is not null) _h.Toast(r.Note);
        return null;
    }

    // ---- menus ----

    /// <summary><paramref name="rename"/>: the row's own rename in place (the web's RenameInput); without it Rename asks in a dialog.</summary>
    public void NotebookMenu(FrameworkElement anchor, Notebook nb, Action? rename = null)
    {
        // unified workspaces: Share, Rename, colour and Delete need Manage on the notebook; View hides the editing entries
        var manage = nb.Role == GrantLevel.Manage;
        var items = new List<MenuEntry>();
        if (nb.Role != GrantLevel.View) items.Add(new("New section", "folder-plus", () => NewSection(nb.Id, null)));
        if (manage)
        {
            items.Add(new("Rename", "pencil", rename ?? (() => RenameDialog(TreeKind.Notebook, nb.Id, nb.Name))));
            items.Add(new("Share…", "user-plus", () => NotebookShareDialog.Show(_h, nb.Id, nb.Name), Id: "menu-notebook-share"));
            // another workspace you can add notebooks to (the web's canMoveWorkspace); also reachable by dragging the notebook onto a workspace group in the dropdown
            if (NotebookMoveRules.CanMove(true, _h.Source.WorkspaceOfNotebook(nb.Id), _h.Source.Workspaces))
                items.Add(new(L10n.MoveNotebookMenu, "folder-input", () => MoveNotebookDialog.Show(_h, nb.Id, nb.Name), Id: "menu-notebook-move-workspace"));
        }
        // Catch up: Follow ▸ only for a notebook you share with someone (the follow list has it); a notebook only you see, or a server without Catch up, keeps today's menu
        if (CatchUpRules.LevelOf(_h.CatchUp.Follow, nb.Id) is not null)
            items.Add(new("Follow", "bell", () => FollowMenu(anchor, nb, rename), Hint: "›", Id: "menu-notebook-follow"));
        if (_h.CatchUp.Follow is { Supported: true }) _ = _h.CatchUp.LoadFollow();   // fresh for the next time (a notebook shared since)
        items.Add(new("Print…", "printer", () => PrintNotebook(nb), Id: "menu-notebook-print"));
        AddMoveSteps(items, TreeKind.Notebook, nb.Id);
        if (manage)
        {
            items.Add(MenuEntry.Colours(nb.ColorHex, c => Recolour(TreeKind.Notebook, nb.Id, c)));
            items.Add(MenuEntry.Sep());
            items.Add(new("Delete notebook", "trash", () => DeleteDialog(TreeKind.Notebook, nb.Id, nb.Name), Danger: true));
        }
        PopupMenu.Show(O, items, anchor, endAlign: false, id: "menu-notebook");
    }

    /// <summary>The notebook menu's Follow ▸ view (the web's FollowMenuItems): back to the menu, three radio items with a line under each
    /// (All activity, Catch-up only, Muted), then "Catch up on this notebook" (the bell's panel on Catch up, filtered to it) while Catch up is on.</summary>
    public void FollowMenu(FrameworkElement anchor, Notebook nb, Action? rename = null)
    {
        var current = CatchUpRules.LevelOf(_h.CatchUp.Follow, nb.Id) ?? FollowLevelKind.CatchUp;
        var items = new List<MenuEntry>
        {
            new("Follow", "chevron-left", () => NotebookMenu(anchor, nb, rename), Id: "menu-follow-back"),
            MenuEntry.Sep(),
        };
        foreach (var (level, label, note) in CatchUpRules.Levels)
        {
            var lv = level;
            items.Add(MenuEntry.Block((b, close) => FollowRow(b, close, label, note, lv == current, "menu-follow-" + lv.ToString().ToLowerInvariant(), () => SetLevel(nb.Id, lv)), 50));
        }
        if (_h.CatchUp.Shown)
        {
            items.Add(MenuEntry.Sep());
            items.Add(new("Catch up on this notebook", "check-check", () => _h.OpenBell(BellTabKind.CatchUp, nb.Id), Id: "menu-follow-catch-up"));
        }
        PopupMenu.Show(O, items, anchor, endAlign: false, id: "menu-follow", width: 380);
    }

    private async void SetLevel(string id, FollowLevelKind level)
    {
        if (await _h.CatchUp.SetLevel(id, level) is { } err) _h.Toast(err, true);
    }

    /// <summary>A radio row of the Follow view: a check in the icon column when it is the level, the label, and its line in muted text under it.</summary>
    private static UIElement FollowRow(Func<string, Microsoft.UI.Xaml.Media.Brush> b, Action close, string label, string note, bool on, string id, Action pick)
    {
        var g = new Microsoft.UI.Xaml.Controls.Grid { ColumnSpacing = 10 };
        g.ColumnDefinitions.Add(new Microsoft.UI.Xaml.Controls.ColumnDefinition { Width = new GridLength(18) });
        g.ColumnDefinitions.Add(new Microsoft.UI.Xaml.Controls.ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        if (on) g.Children.Add(new Icon("check", 15, b("Accent")) { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 2, 0, 0) });
        var col = new Microsoft.UI.Xaml.Controls.StackPanel { Spacing = 1 };
        col.Children.Add(Ui.Text(label, 14, b("Text")));
        col.Children.Add(Ui.Text(note, 12, b("TextMuted")));
        Microsoft.UI.Xaml.Controls.Grid.SetColumn(col, 1);
        g.Children.Add(col);
        var btn = new Microsoft.UI.Xaml.Controls.Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 50, Padding = new Thickness(10, 6, 10, 6), CornerRadius = new CornerRadius(6),
            HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Center, Content = g,
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(btn, id);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(btn, label + (on ? " (selected)" : ""));
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetHelpText(btn, note);
        btn.Click += (_, _) => { close(); if (!on) pick(); };
        return btn;
    }

    public void SectionMenu(FrameworkElement? anchor, Notebook? nb, Section s, global::Windows.Foundation.Point? at = null, Action? rename = null)
    {
        if (!CanEditNotebook(nb?.Id ?? NotebookOf(s.Id)))
        {
            // a viewer: nothing that changes the section (the web shows them no section menu); printing stays
            PopupMenu.Show(O, new List<MenuEntry> { new("Print…", "printer", () => PrintSection(s), Id: "menu-section-print") }, anchor, endAlign: false, at: at, id: "menu-section");
            return;
        }
        var items = new List<MenuEntry>
        {
            new("New page", "file-plus", () => NewPage(s.Id)),
            new("New page from template…", "layout-template", () => TemplatePicker.Show(_h, s.Id, s.Name), Id: "menu-new-from-template"),
            new(L10n.PageMenuImportPdf, "file-up", () => PrintoutImport.ImportAsPage(_h, s.Id), Id: "menu-import-pdf"),
            new("Default template…", "file-cog", () => TemplateManager.Default(_h, s.Id, s.Name), Id: "menu-default-template"),
            new("Manage templates…", "layout-template", () => TemplateManager.Manage(_h, s.Id, s.Name), Id: "menu-manage-templates"),
            new("Rename", "pencil", rename ?? (() => RenameDialog(TreeKind.Section, s.Id, s.Name))),
            new("Duplicate", "copy", () => Duplicate(TreeKind.Section, s.Id)),
            new("Move to…", "folder-input", () => MoveDialog(TreeKind.Section, s.Id, s.Name)),
        };
        // no "New subsection" on a third-level section: nothing nests under it (the web's canNest)
        if (MoveRules.CanNest(SectionDepth(s.Id), 1))
            items.Insert(5, new("New subsection", "folder-plus", () => NewSection(nb?.Id ?? NotebookOf(s.Id) ?? "", s.Id), Id: "menu-new-subsection"));
        items.Add(new("Print…", "printer", () => PrintSection(s), Id: "menu-section-print"));
        AddMoveSteps(items, TreeKind.Section, s.Id);
        items.Add(MenuEntry.Colours(s.ColorHex, c => Recolour(TreeKind.Section, s.Id, c)));
        items.Add(MenuEntry.Sep());
        items.Add(new("Delete section", "trash", () => DeleteDialog(TreeKind.Section, s.Id, s.Name), Danger: true));
        PopupMenu.Show(O, items, anchor, endAlign: false, at: at, id: "menu-section");
    }

    public void PageMenu(FrameworkElement? anchor, PageSummary p, global::Windows.Foundation.Point? at = null, bool current = false, Action? rename = null)
    {
        if (current) { OpenPageMenu(anchor, p, at); return; }
        var favs = _h.Favourites();
        var isFav = favs.Contains(p.Id);
        var items = new List<MenuEntry>
        {
            new(isFav ? "Remove from favourites" : "Add to favourites", isFav ? "star-off" : "star", () => _h.SetFavourites(Left9Rules.ToggleFavourite(favs, p.Id)), Id: "menu-favourite"),
        };
        if (isFav && favs.Count > 1)
        {
            var pos = favs.IndexOf(p.Id);
            if (pos > 0) items.Add(new("Move up in favourites", "arrow-up", () => _h.SetFavourites(Left9Rules.MoveFavourite(favs, p.Id, -1)), Id: "menu-favourite-up"));
            if (pos < favs.Count - 1) items.Add(new("Move down in favourites", "arrow-down", () => _h.SetFavourites(Left9Rules.MoveFavourite(favs, p.Id, 1)), Id: "menu-favourite-down"));
        }
        items.Add(new("Copy link", "link-2", () => CopyPageLink(p.Id), Id: "menu-copy-link"));
        // a favourite of another workspace: its row opens it there (the rest of the menu is for the pages of the workspace in hand)
        if (S.WorkspaceOfPage(p.Id) is { } home && home != S.CurrentWorkspaceId)
        {
            PopupMenu.Show(O, items, anchor, endAlign: true, at: at, id: "menu-page");
            return;
        }
        // a viewer keeps the favourites, the history, printing and export; nothing that changes the page or where it is (the web's notesRows canEdit)
        var edit = CanEditPage(p.Id);
        if (edit)
        {
            items.AddRange(new MenuEntry[]
            {
                new("Rename", "pencil", rename ?? (() => RenameDialog(TreeKind.Page, p.Id, p.Title == "Untitled" ? "" : p.Title))),
                new("Change icon", "star", () => PageDialogs.IconPicker(_h, p.Id, !string.IsNullOrEmpty(p.Emoji)), Id: "menu-page-icon"),
            });
            if (!p.Locked) items.Add(new("Duplicate", "copy", () => Duplicate(TreeKind.Page, p.Id)));
            items.Add(new("Move to…", "folder-input", () => MoveDialog(TreeKind.Page, p.Id, p.Title, pages: ActingPages(p.Id))));
            AddMoveSteps(items, TreeKind.Page, p.Id);
        }
        items.Add(MenuEntry.Sep());
        if (!p.Locked) items.Add(new("Share…", "user-plus", () => PageDialogs.Share(_h, p.Id, p.Title == "Untitled" ? "" : p.Title), Id: "menu-share"));
        items.Add(new("Version history", "rotate-ccw", () => PageDialogs.VersionHistory(_h, p.Id), Id: "menu-version-history"));
        if (current && !p.Locked) items.Add(new("Use a template…", "layout-template", () => PageView.Current?.OpenTemplates(), Id: "menu-use-template"));
        if (current && !p.Locked) items.Add(new("Save as template…", "layout-template", () => TemplatePicker.Save(_h, p.Id, p.Title == "Untitled" ? "" : p.Title), Id: "menu-save-template"));
        if (current && !p.Locked) items.Add(new("Print…", "printer", () => PageView.Current?.Print(), Hint: "Ctrl+P", Id: "menu-print"));
        if (current && !p.Locked) items.Add(new("Export as PDF", "file-down", () => PageView.Current?.ExportPdf(), Id: "menu-export-pdf"));
        if (current) items.Add(new("Export as Markdown", "download", () => PageDialogs.ExportMarkdown(_h, p.Id, p.Title == "Untitled" ? "" : p.Title), Id: "menu-export-markdown"));
        if (current && !p.Locked && S.CanEditBoxes(p.Id)) items.Add(new("Import Markdown…", "file-up", () => _ = PageView.PickAndImport(), Id: "menu-import-markdown"));
        if (p.Locked)
        {
            if (S.LockState.Unlocked) items.Add(new(L10n.PageMenuLockNow, "lock", LockNow, Id: "menu-lock-now"));
            if (edit) items.Add(new(L10n.PageMenuRemoveLock, "lock-open", () => PageDialogs.Lock(_h, LockMode.RemoveLock, p.Id, p.Title), Id: "menu-remove-lock"));
        }
        else if (edit) items.Add(new("Lock page", "lock", () => PageDialogs.Lock(_h, LockMode.LockPage, p.Id, p.Title), Id: "menu-lock-page"));
        if (edit)
        {
            items.Add(MenuEntry.Sep());
            items.Add(new("Delete page", "trash", () => DeleteDialog(TreeKind.Page, p.Id, p.Title), Danger: true));
        }
        PopupMenu.Show(O, items, anchor, endAlign: true, at: at, id: "menu-page");
    }

    /// <summary>"Copy link" (the web's notesRows.tsx): the page's web address on the clipboard and "Link copied"; if the clipboard refuses, the address is shown instead.</summary>
    private void CopyPageLink(string pageId)
    {
        if (PageLinkRules.Url(_h.Server, S.WorkspaceOfPage(pageId) ?? S.CurrentWorkspaceId, pageId) is not { } url) return;
        try
        {
            var dp = new global::Windows.ApplicationModel.DataTransfer.DataPackage();
            dp.SetText(url);
            global::Windows.ApplicationModel.DataTransfer.Clipboard.SetContent(dp);
            _h.Toast("Link copied");
        }
        catch { _h.Toast(url); }
    }

    private async void LockNow() { var e = await S.LockNow(); _h.Toast(e ?? "Locked pages are locked", e is not null); }

    /// <summary>The open page's "…" menu, item for item the web's PageMenuItems (src/pages/PageView.tsx) as on the Mac: Share…; Lock page, or Lock now and Remove lock…
    /// on a locked page; Duplicate and Save as template…; Version history; the exports, Print, "Print page colour" (kept on this device) and the imports (editors
    /// only); then Move to… and Copy to… (the Move dialog, not the whole tree inside the menu) and Delete page. Change icon and Use a template… stay on Windows.</summary>
    private void OpenPageMenu(FrameworkElement? anchor, PageSummary p, global::Windows.Foundation.Point? at)
    {
        var manage = CanEditPage(p.Id);                 // the web's canManage: may move, copy, duplicate and delete it
        var edit = manage && S.CanEditBoxes(p.Id);      // canEdit: may change what is on it
        var title = p.Title == "Untitled" ? "" : p.Title;
        var items = new List<MenuEntry>();
        if (!p.Locked)
        {
            items.Add(new("Share…", "user-plus", () => PageDialogs.Share(_h, p.Id, title), Id: "menu-share"));
            items.Add(MenuEntry.Sep());
        }
        if (p.Locked)
        {
            items.Add(new(L10n.PageMenuLockNow, "lock", LockNow, Id: "menu-lock-now"));
            items.Add(new(L10n.PageMenuRemoveLock, "lock-open", () => PageDialogs.Lock(_h, LockMode.RemoveLock, p.Id, p.Title), Id: "menu-remove-lock"));
        }
        else if (edit) items.Add(new("Lock page", "lock", () => PageDialogs.Lock(_h, LockMode.LockPage, p.Id, p.Title), Id: "menu-lock-page"));
        if (manage && !p.Locked)
        {
            items.Add(new("Duplicate", "copy", () => Duplicate(TreeKind.Page, p.Id)));
            items.Add(new("Save as template…", "layout-template", () => TemplatePicker.Save(_h, p.Id, title), Id: "menu-save-template"));
        }
        items.Add(new("Version history", "rotate-ccw", () => PageDialogs.VersionHistory(_h, p.Id), Id: "menu-version-history"));
        items.Add(MenuEntry.Sep());
        items.Add(new("Export as Markdown", "file-down", () => PageDialogs.ExportMarkdown(_h, p.Id, title), Id: "menu-export-markdown"));
        items.Add(new("Export as PDF…", "file-down", () => PageView.Current?.ExportPdf(), Id: "menu-export-pdf"));
        items.Add(new("Print", "printer", () => PageView.Current?.Print(), Hint: "Ctrl+P", Id: "menu-print"));
        var colour = AppSettings.PrintPageColour;
        items.Add(new(L10n.PageMenuPrintPageColour, "palette", () => AppSettings.PrintPageColour = !colour, Check: colour, Id: "menu-print-colour"));
        if (edit)
        {
            items.Add(new("Import Markdown…", "file-up", () => _ = PageView.PickAndImport(), Id: "menu-import-markdown"));
            items.Add(new(L10n.PageMenuImportPdf, "file-up", () => PrintoutImport.ImportAsPage(_h, SectionOfPage(p.Id)), Id: "menu-import-pdf"));
            items.Add(new("Change icon", "star", () => PageDialogs.IconPicker(_h, p.Id, !string.IsNullOrEmpty(p.Emoji)), Id: "menu-page-icon"));
            if (!p.Locked) items.Add(new("Use a template…", "layout-template", () => PageView.Current?.OpenTemplates(), Id: "menu-use-template"));
        }
        if (manage)
        {
            items.Add(MenuEntry.Sep());
            items.Add(new(L10n.PageMenuMoveTo, "folder-input", () => MoveDialog(TreeKind.Page, p.Id, p.Title), Id: "menu-move-to"));
            items.Add(new(L10n.PageMenuCopyTo, "copy", () => MoveDialog(TreeKind.Page, p.Id, p.Title, copy: true), Id: "menu-copy-to"));
            items.Add(MenuEntry.Sep());
            items.Add(new("Delete page", "trash", () => DeleteDialog(TreeKind.Page, p.Id, p.Title), Danger: true));
        }
        PopupMenu.Show(O, items, anchor, endAlign: true, at: at, id: "menu-page");
    }

    /// <summary>The page-options "…" menu of the top bar, for the page that is open.</summary>
    public void PageMenuFor(FrameworkElement anchor, string pageId)
    {
        var p = FindPage(pageId) ?? (S.GetPage(pageId) is { } np ? new PageSummary(pageId, np.Title, np.OpenTasks, np.Emoji, np.Locked) : null);
        if (p is not null) PageMenu(anchor, p, null, current: true);
    }

    // ---- tree lookups ----

    private IEnumerable<(Section S, string NotebookId, string? ParentId)> Sections()
    {
        IEnumerable<(Section, string, string?)> Walk(Section s, string nb, string? parent)
        {
            yield return (s, nb, parent);
            foreach (var c in s.Children) foreach (var x in Walk(c, nb, s.Id)) yield return x;
        }
        foreach (var n in S.Notebooks) foreach (var s in n.Sections) foreach (var x in Walk(s, n.Id, null)) yield return x;
    }

    /// <summary>How deep a section sits: 1 at the top of its notebook (sectionDepth).</summary>
    private int SectionDepth(string sectionId)
    {
        var all = Sections().ToList();
        var depth = 1;
        for (var parent = all.FirstOrDefault(x => x.S.Id == sectionId).ParentId; parent is not null && depth < 12; parent = all.FirstOrDefault(x => x.S.Id == parent).ParentId) depth++;
        return depth;
    }

    private string? NotebookOf(string sectionId) => Sections().FirstOrDefault(x => x.S.Id == sectionId).NotebookId;
    private PageSummary? FindPage(string id) => Sections().SelectMany(x => x.S.Pages).FirstOrDefault(p => p.Id == id);

    // ---- colours and order ----

    public async void Recolour(TreeKind kind, string id, string hex)
    {
        var err = await Run(S.SetColor(kind, id, hex));
        if (err is not null) _h.Toast(err, true);
    }

    private async void SetPrivate(string notebookId, bool isPrivate)
    {
        var r = await S.SetNotebookPrivate(notebookId, isPrivate);
        _h.Toast(r.Ok ? (isPrivate ? "Only you and the people you pick can see this notebook" : "Everyone in the workspace can see this notebook") : r.Error ?? "Couldn't change who sees it", !r.Ok);
    }

    /// <summary>The ids of the item's siblings in order (a page's section, a section's parent or notebook, the notebooks) and what a move call needs to place it.</summary>
    internal (IReadOnlyList<string> Siblings, string NotebookId, string? ParentId) PlaceOf(TreeKind kind, string id)
    {
        switch (kind)
        {
            case TreeKind.Notebook: return (S.Notebooks.Select(n => n.Id).ToList(), id, null);
            case TreeKind.Page:
            {
                var host = Sections().FirstOrDefault(x => x.S.Pages.Any(p => p.Id == id));
                return host.S is null ? (Array.Empty<string>(), "", null) : (host.S.Pages.Select(p => p.Id).ToList(), host.NotebookId, host.S.Id);
            }
            default:
            {
                var me = Sections().FirstOrDefault(x => x.S.Id == id);
                if (me.S is null) return (Array.Empty<string>(), "", null);
                return (Sections().Where(x => x.NotebookId == me.NotebookId && x.ParentId == me.ParentId).Select(x => x.S.Id).ToList(), me.NotebookId, me.ParentId);
            }
        }
    }

    /// <summary>Move up / Move down: the menu and keyboard way to reorder what a drag in the tree does.</summary>
    private void AddMoveSteps(List<MenuEntry> items, TreeKind kind, string id)
    {
        var (sibs, _, _) = PlaceOf(kind, id);
        if (ShellRules.StepIndex(sibs, id, -1) is not null) items.Add(new("Move up", "arrow-up", () => Step(kind, id, -1), Id: "menu-move-up"));
        if (ShellRules.StepIndex(sibs, id, 1) is not null) items.Add(new("Move down", "arrow-down", () => Step(kind, id, 1), Id: "menu-move-down"));
    }

    public async void Step(TreeKind kind, string id, int step)
    {
        var (sibs, nb, parent) = PlaceOf(kind, id);
        if (ShellRules.StepIndex(sibs, id, step) is not { } to) return;
        var err = await Run(S.MoveTo(kind, id, nb, parent, to));
        if (err is not null) _h.Toast(err, true);
    }

    /// <summary>A drop in the tree: put the item at <paramref name="index"/> among the children of <paramref name="parentId"/> (a section; for a section null is its notebook's top level).</summary>
    public async void Drop(TreeKind kind, string id, string notebookId, string? parentId, int? index)
    {
        if (kind == TreeKind.Page) _h.KeepSectionOf(new[] { id }, parentId);
        var err = await Run(S.MoveTo(kind, id, notebookId, parentId, index));
        if (err is not null) _h.Toast(err, true);
    }

    // ---- several picked pages (PageSelectRules; the web's movePages) ----

    /// <summary>Every page of the notebooks on screen, in tree order.</summary>
    private List<string> PageOrder() => Sections().SelectMany(x => x.S.Pages.Select(p => p.Id)).ToList();

    /// <summary>The pages a drag of this row, or "Move to…" from its menu, acts on: the picked ones when it is one of several (in tree order), else just it.</summary>
    internal IReadOnlyList<string> ActingPages(string rowId)
    {
        var order = PageOrder();
        // picked pages that are gone, or were picked in another notebook, are left out
        string? Home(string id) => SectionOfPage(id) is { } sec ? NotebookOf(sec) : null;
        var nb = Home(rowId);
        var sel = PageSelectRules.Keep(_h.PageSel, id => order.Contains(id) && Home(id) == nb && CanEditPage(id));
        return PageSelectRules.Acting(sel, rowId, order);
    }

    /// <summary>Where a drop puts several dragged pages: the section and the index among its pages that are not moving (null: last), or null when the drop is
    /// not allowed (onto one of the dragged pages, or not onto a page or section).</summary>
    internal (string SectionId, int? Index)? DropPlanPages(IReadOnlyList<string> ids, TreeKind targetKind, string targetId, ShellRules.Zone zone)
    {
        if (targetKind == TreeKind.Section) return (targetId, null);
        if (targetKind != TreeKind.Page || ids.Contains(targetId) || SectionOfPage(targetId) is not { } host) return null;
        var sibs = PlaceOf(TreeKind.Page, targetId).Siblings.Where(x => !ids.Contains(x)).ToList();
        return (host, ShellRules.DropIndex(sibs, targetId, zone != ShellRules.Zone.Before));
    }

    /// <summary>Move several pages into a section, kept together in the order given, at <paramref name="index"/> among its other pages (null: last). The picked
    /// pages end (the web's movePages).</summary>
    internal Task<string?> MovePages(IReadOnlyList<string> ids, string sectionId, int? index, Action? ok = null)
    {
        var target = Sections().FirstOrDefault(x => x.S.Id == sectionId).S?.Pages.Select(p => p.Id).ToList() ?? new List<string>();
        var steps = PageSelectRules.Steps(target, ids, index);
        _h.ClearPageSel();
        _h.KeepSectionOf(ids, sectionId);
        return Run(S.MovePages(sectionId, steps), _ => ok?.Invoke());
    }

    /// <summary>A drop of several dragged pages in the tree.</summary>
    public async void DropPages(IReadOnlyList<string> ids, string sectionId, int? index)
    {
        var err = await MovePages(ids, sectionId, index);
        if (err is not null) _h.Toast(err, true);
    }

    /// <summary>A notebook dropped before or after another in the notebook picker (the same move as Move up / Move down, with a place).</summary>
    public void DropNotebook(string dragId, string targetId, bool after)
    {
        var sibs = S.Notebooks.Select(n => n.Id).Where(i => i != dragId).ToList();
        Drop(TreeKind.Notebook, dragId, dragId, null, ShellRules.DropIndex(sibs, targetId, after));
    }

    /// <summary>Whether <paramref name="candidate"/> is the section <paramref name="id"/> or inside it (a section cannot go into itself).</summary>
    internal bool IsSelfOrInside(string id, string candidate)
    {
        var all = Sections().ToList();
        for (var cur = (string?)candidate; cur is not null;)
        {
            if (cur == id) return true;
            cur = all.FirstOrDefault(x => x.S.Id == cur).ParentId;
        }
        return false;
    }

    /// <summary>Where a drop puts the dragged item: its notebook, parent section (null: top level; for a page the section) and index among the new siblings without itself
    /// (null: last), or null when the drop is not allowed (a section onto a page, a section into itself or what it holds, an item onto itself).</summary>
    internal (string NotebookId, string? ParentId, int? Index)? DropPlan(TreeKind dragKind, string dragId, TreeKind targetKind, string targetId, ShellRules.Zone zone)
    {
        if (dragKind == TreeKind.Page)
        {
            if (targetKind == TreeKind.Section) return (NotebookOf(targetId) ?? "", targetId, null);
            var host = SectionOfPage(targetId);
            if (host is null || targetId == dragId) return null;
            var sibs = PlaceOf(TreeKind.Page, targetId).Siblings.Where(x => x != dragId).ToList();
            return (NotebookOf(host) ?? "", host, ShellRules.DropIndex(sibs, targetId, zone != ShellRules.Zone.Before));
        }
        if (dragKind == TreeKind.Section)
        {
            if (targetKind != TreeKind.Section || IsSelfOrInside(dragId, targetId)) return null;
            var nb = NotebookOf(targetId) ?? "";
            if (zone == ShellRules.Zone.Into) return (nb, targetId, null);
            var sibs = PlaceOf(TreeKind.Section, targetId).Siblings.Where(x => x != dragId).ToList();
            return (nb, ParentOf(targetId), ShellRules.DropIndex(sibs, targetId, zone == ShellRules.Zone.After));
        }
        return null;
    }

    internal string? SectionNotebook(string sectionId) => NotebookOf(sectionId);

    /// <summary>Whether this person may change what is in the notebook (the web's canEdit): the tree is loaded and the notebook isn't View only for them (a workspace
    /// viewer's notebooks are View). Viewers aren't offered New page, Rename, Duplicate, Move, Delete or drags (Mac audit 53).</summary>
    internal bool CanEditNotebook(string? notebookId) =>
        S.CanEditTree && (S.Notebooks.FirstOrDefault(n => n.Id == notebookId)?.Role ?? GrantLevel.Manage) != GrantLevel.View;
    internal bool CanEditPage(string pageId) => S.CanEditPage(pageId) && (SectionOfPage(pageId) is not { } sec || CanEditNotebook(NotebookOf(sec)));
    internal string? ParentOf(string sectionId) => Sections().FirstOrDefault(x => x.S.Id == sectionId).ParentId;
    internal string? SectionOfPage(string pageId) => Sections().FirstOrDefault(x => x.S.Pages.Any(p => p.Id == pageId)).S?.Id;

    // ---- actions ----

    /// <summary>"New notebook" under a workspace's header (the workspace is the one clicked; null: the one in hand).</summary>
    public void NewNotebook(string? workspaceId = null) => NewNotebookDialog.Show(_h, workspaceId);

    /// <summary>An owner/admin clicked a notebook they can't open (docs/design/screens/notebook-access-admin.png): it exists, who owns it, never what is in it.</summary>
    public void OtherNotebookInfo(OtherNotebookInfo nb)
    {
        var wsName = _h.Source.Workspaces.FirstOrDefault(w => w.Id == nb.WorkspaceId)?.Name ?? "this workspace";
        var owner = nb.OwnerName ?? "its owner";
        var body = $"Notebook in {wsName} · not shared with you.\n\nOwner: {owner}\n\nAs an owner or admin of {wsName} you see that this notebook exists, not what is in it. Ask {owner} to share it with you.";
        // the web's notebook access dialog: the same words, and "Request access" under them
        AccessRequestDialogs.NotebookByName(_h, nb.Id, nb.Name, body);
    }

    public void NewSection(string notebookId, string? parentId) =>
        Dialogs.Prompt(O, parentId is null ? "New section" : "New subsection", "Name", "", "Create", name => Run(S.CreateSection(notebookId, parentId, name)));

    /// <summary>A new, untitled page in the section, opened at once.</summary>
    public async void NewPage(string sectionId)
    {
        var err = await Run(S.CreatePage(sectionId, ""), r => { if (r.Id is not null) _h.OpenPage(r.Id); });
        if (err is not null) _h.Toast(err, true);
    }

    public void RenameDialog(TreeKind kind, string id, string current) =>
        Dialogs.Prompt(O, "Rename " + kind.ToString().ToLowerInvariant(), kind == TreeKind.Page ? "Title" : "Name", current, "Rename", name => Run(S.Rename(kind, id, name)));

    /// <summary>The new name from a row's rename in place; a refusal is a toast.</summary>
    public async void Rename(TreeKind kind, string id, string name)
    {
        if (await Run(S.Rename(kind, id, name)) is { } err) _h.Toast(err, true);
    }

    public async void Duplicate(TreeKind kind, string id)
    {
        var err = await Run(S.Duplicate(kind, id), r => { if (kind == TreeKind.Page && r.Id is not null) _h.OpenPage(r.Id); });
        if (err is not null) _h.Toast(err, true);
        else if (kind == TreeKind.Section) _h.Toast("Section duplicated");   // the web's toast
    }

    public void DeleteDialog(TreeKind kind, string id, string name)
    {
        var what = kind.ToString().ToLowerInvariant();
        // as the web: only a notebook asks first; a page or section goes to the Trash at once, and the toast's Undo brings it back
        if (kind != TreeKind.Notebook)
        {
            async void Go()
            {
                // a page with open tasks asks what happens to them (the web's moveToTrash): to the Trash with the page, or kept in the task list without a page
                var open = kind == TreeKind.Page ? await S.OpenTasksOnPage(id) : 0;
                if (open > 0)
                {
                    var count = DeletePageRules.Count(open, L10n.DeletePageOpenTaskOne, n => L10n.DeletePageOpenTasks(n));
                    Dialogs.ConfirmOrKeep(O, L10n.DeletePageTitle(name.Length > 0 ? name : L10n.DeletePageUntitled), L10n.DeletePageMessage(count), L10n.DeletePageKeep(count), L10n.DeletePageMoveAll,
                        keep => Run(S.Delete(kind, id, keep), _ => _h.Toast(keep ? DeletePageRules.Toast(0, open, DeleteWords) : "Moved to the Trash", false, () => UndoDelete(kind, id))));
                    return;
                }
                if (await Run(S.Delete(kind, id), _ => _h.Toast("Moved to the Trash", false, () => UndoDelete(kind, id))) is { } err) _h.Toast(err, true);
            }
            Go();
            return;
        }
        Dialogs.Confirm(O, $"Delete {what}?", $"“{name}” moves to the Trash. You can restore it from there for 60 days.", "Delete", true,
            () => Run(S.Delete(kind, id), _ => _h.Toast("Moved to the Trash", false, () => UndoDelete(kind, id))));
    }

    private static DeletePageRules.Words DeleteWords => new(L10n.DeletePageOpenTaskOne, n => L10n.DeletePageOpenTasks(n), L10n.DeletePageTaskOne, n => L10n.DeletePageTasks(n),
        L10n.DeletePageMoved, d => L10n.DeletePageMovedWith(d), t => L10n.DeletePageWithTasks(t), t => L10n.DeletePageKept(t));

    /// <summary>The Undo of the "Moved to the Trash" toast: the item is found in the Trash and restored (the web's and Apple's toast with Undo).</summary>
    private async void UndoDelete(TreeKind kind, string id)
    {
        var list = await S.LoadTrash();
        var item = list.Items.FirstOrDefault(i => i.Kind == kind && i.Id == id);
        if (item is null) { _h.Toast(list.Error ?? "It is no longer in the Trash", true); return; }
        var err = await Run(S.Restore(item));
        if (err is not null) _h.Toast(err, true);
    }

    /// <summary><paramref name="pages"/>: "Move to…" from the row of one of several picked pages moves them all (the title says how many; no Copy to).</summary>
    public void MoveDialog(TreeKind kind, string id, string name, bool copy = false, IReadOnlyList<string>? pages = null)
    {
        if (kind == TreeKind.Page && !copy && pages is { Count: > 1 }) { MovePagesDialog(pages); return; }
        var dests = new List<Dialogs.Dest>();
        string? currentSection = Sections().FirstOrDefault(x => kind == TreeKind.Page ? x.S.Pages.Any(p => p.Id == id) : x.S.Id == id).ParentId;
        string? currentPageSection = kind == TreeKind.Page ? Sections().FirstOrDefault(x => x.S.Pages.Any(p => p.Id == id)).S?.Id : null;
        string? currentNotebook = kind == TreeKind.Section ? Sections().FirstOrDefault(x => x.S.Id == id).NotebookId : null;
        // a section takes its subsections with it: it goes only where the whole of it stays within the nesting limit (the web's canNestUnder)
        var height = kind == TreeKind.Section && Sections().FirstOrDefault(x => x.S.Id == id).S is { } moving ? MoveRules.Height(moving) : 0;
        void Walk(IEnumerable<Section> list, Notebook n, int depth, IReadOnlyList<string> above)
        {
            foreach (var s in list)
            {
                if (kind == TreeKind.Section && s.Id == id) continue;   // not into itself or what it holds
                var path = above.Append(s.Name).ToList();
                if (kind == TreeKind.Page || MoveRules.CanNest(depth, height))
                    dests.Add(new Dialogs.Dest(s.Name, depth, true, n.Id, s.Id, Current: kind == TreeKind.Page ? s.Id == currentPageSection : s.Id == currentSection && n.Id == currentNotebook,
                        Find: MoveRules.Path(n.Name, path)));
                Walk(s.Children, n, depth + 1, path);
            }
        }
        foreach (var n in S.Notebooks)
        {
            // the notebook's name heads its sections; a section can also go to its "Top level" (the web's MoveDialog)
            dests.Add(new Dialogs.Dest(n.Name, 0, false, n.Id, null));
            if (kind == TreeKind.Section)
                dests.Add(new Dialogs.Dest(MoveRules.TopLevel, 1, true, n.Id, null, Current: n.Id == currentNotebook && currentSection is null, Find: n.Name, Slug: n.Name));
            Walk(n.Sections, n, 1, Array.Empty<string>());
        }
        // a page can also be copied anywhere, its own section included (the web's Move to / Copy to switch)
        Func<Dialogs.Dest, Task<string?>>? copyTo = kind == TreeKind.Page
            ? d => d.SectionId is { } sid ? Run(S.CopyPageTo(id, sid), _ => _h.Toast("Copied")) : Task.FromResult<string?>(null)
            : null;
        Dialogs.Pick(O, $"Move “{name}” to…", dests, d => { if (kind == TreeKind.Page) _h.KeepSectionOf(new[] { id }, d.SectionId); return Run(S.Move(kind, id, d.NotebookId, d.SectionId), _ => _h.Toast("Moved")); }, copyTo, $"Copy “{name}” to…", startCopying: copy, filter: true);
    }

    /// <summary>"Move N pages to…": the sections of every notebook; the one they are all in already is marked as where they are.</summary>
    private void MovePagesDialog(IReadOnlyList<string> pages)
    {
        var homes = pages.Select(SectionOfPage).Distinct().ToList();
        var home = homes.Count == 1 ? homes[0] : null;
        var dests = new List<Dialogs.Dest>();
        void Walk(IEnumerable<Section> list, Notebook n, int depth, IReadOnlyList<string> above)
        {
            foreach (var s in list)
            {
                var path = above.Append(s.Name).ToList();
                dests.Add(new Dialogs.Dest(s.Name, depth, true, n.Id, s.Id, Current: s.Id == home, Find: MoveRules.Path(n.Name, path)));
                Walk(s.Children, n, depth + 1, path);
            }
        }
        foreach (var n in S.Notebooks)
        {
            dests.Add(new Dialogs.Dest(n.Name, 0, false, n.Id, null));
            Walk(n.Sections, n, 1, Array.Empty<string>());
        }
        Dialogs.Pick(O, L10n.PageMenuMovePagesTo(pages.Count), dests,
            d => d.SectionId is { } sid ? MovePages(pages, sid, null, () => _h.Toast($"{pages.Count} pages moved")) : Task.FromResult<string?>(null), filter: true);
    }
}
