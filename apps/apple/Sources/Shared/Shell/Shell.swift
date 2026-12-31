import NotiveloCore
import Observation
import SwiftUI

/// What the iPad shell shows and which menu is open (the web app's AppShell state).
@Observable
final class Shell {
    enum Route: Equatable {
        /// The Notes overview (no page selected).
        case notes
        /// A page: a live page id, or `corpus:<case>` in corpus mode.
        case page(String)
        /// A section with no page open (the empty-section screen).
        case section(String)
        /// A page in the Trash, read-only: its id and title (`TrashedPage.swift`).
        case trashedPage(String, String)
        /// Tasks: a view (Today, Upcoming, My Tasks, All tasks, Team) shown as a list or a calendar (`tv.presentation`).
        case tasks(TaskList)
        /// Settings (personal): Profile, Appearance, Security, About.
        case settings
    }

    typealias TaskList = TaskListKind

    enum Menu: Equatable {
        case inbox
        /// "On this page now" (the page bar's avatars).
        case presence
        case account, workspace, notebookPicker, notebookOptions, pageOptions
        case section(String)
        case pageRow(String)
        /// The emoji picker of a page's icon (the row above its title).
        case pageIcon(String)
        case blockType, textColor, highlight, taskSplit, pageColor, ruleLines, tableMenu, codeLanguage
        /// The Tasks ribbon's menus (and the phone's filter sheets): group, sort, and the filter kinds.
        case taskGroup, taskSort, taskKinds, taskStatus, taskAssignee, taskAssignedBy, taskTags, taskNoTags, taskNotebook, taskSection, taskTeam, taskPriority, taskMore
        /// The Tasks ribbon's saved views list (and the phone's view options).
        case savedViews
        /// The Tasks ribbon's task actions (Due, Assign, Priority, Tags), its Save menu, and the phone's view list and ⋯ menu
        /// (`TaskViews.swift`).
        case taskSetDue, taskSetAssignee, taskSetPriority, taskSetTags, taskSaveMenu, taskViewsPicker, taskViewOptions
        /// The Notes ribbon's Import menu (From OneNote…, Markdown files…).
        case notesImport
        /// A task line's ⋯ menu in a note (task id, page id): cut, copy, link, select, break free … (TaskModel.swift).
        case taskLine(String, String)
        /// A task row's chip picker (task id, which): due date, priority, assignee or tags, at the chip (`TaskRowInline.swift`).
        case taskRow(String, TaskPick)
    }

    var route: Route {
        didSet { if let pin = panePin, route != .page(pin.pageId) { panePin = nil } }
    }
    /// Set when the open page is moved to another section: the panes stay on the section it came from (the user is organising
    /// that one) while the page stays open. Cleared by opening something else (web `usePanePin`).
    var panePin: (pageId: String, sectionId: String)?

    /// The section the panes show for an open page: its own, or the pinned source section after a move.
    func paneSectionId(ofPage id: String, in tree: Tree) -> String? {
        let own = tree.pages.first(where: { $0.id == id })?.sectionId
        if let pin = panePin, pin.pageId == id, pin.sectionId != own, tree.sections.contains(where: { $0.id == pin.sectionId }) { return pin.sectionId }
        return own
    }
    /// The notification inbox behind the bell.
    let inbox = InboxModel()
    /// The bell's Catch up tab, the follow levels and the return toast (`CatchUp.swift`).
    let catchUp = CatchUpModel()
    var sidebarOpen: Bool?
    var ribbonCollapsed = false
    var menu: Menu?
    var toast: String?
    /// The toast's action ("Undo") and what it does.
    var toastAction: (label: String, run: () -> Void)?
    /// A sticky toast (the new-version banner) has a close button; this runs when it is pressed.
    var toastDismiss: (() -> Void)?
    /// A second action on the toast (the return toast's "Don’t show again").
    var toastAction2: (label: String, run: () -> Void)?
    /// The open tree dialog (new section, move, delete notebook …), see `TreeActions.swift`.
    var dialog: TreeDialog?
    /// The open sharing, version history, Trash or lock dialog (`Sheets.swift`).
    var sheet: ShellSheet?
    /// What "Print selection" prints (set when the question opens, `PrintSelection.swift`).
    var selectionToPrint: ClipboardData?
    /// The box selected as a whole when Print asked "the selected box or the whole page" (`PrintSelection.swift`).
    var boxToPrint: String?
    /// What is typed in "Send feedback": kept when it is closed or the send fails.
    var feedbackDraft = ""
    /// The access requests sent from "Page not found" this session, by page id (`AccessRequests.swift`): its button is then the pending note.
    var accessRequested: [String: AccessRequest] = [:]
    /// The server knows access requests (asked when "Page not found" shows; false until it answers).
    var accessRequestsSupported = false
    /// The live page on screen (version history restores into it).
    @ObservationIgnored weak var openLive: LivePageModel?
    /// The tree row being renamed in place: `page:<id>`, `section:<id>` or `notebook:<id>`.
    var renaming: String?
    /// A row being dragged in the tree (the iPad), see `TreeDrop.swift`.
    var treeDrag: TreeDragState? {
        // Only on a change: the sidebar reads this and must not be redrawn on every move of the finger.
        didSet {
            let page = treeDrag?.payload.hasPrefix("page") == true
            if page != pageDragActive { pageDragActive = page }
        }
    }
    /// A page is being dragged, in the sidebar or the pages panel (the Mac: `watchPageDrag`; touch: `treeDrag`).
    var pageDragActive = false
    @ObservationIgnored var pageDragWatch: _Concurrency.Task<Void, Never>?
    /// The payload of the sidebar row being dragged on the Mac ("page:<id>", "pages:<ids>", "section:<id>"), nil when none is:
    /// a row under the pointer asks `dropPlace` with it whether it would take the drop (`watchDrag`).
    @ObservationIgnored var liveDrag: String?
    @ObservationIgnored var liveDragWatch: _Concurrency.Task<Void, Never>?
    /// Pages picked in the page list or tree to drag together (Cmd/Ctrl/Shift-click on the Mac, select mode on the iPad), see `PageSelection.swift`.
    var selectedPages: [String] = []
    /// The page a Shift-click range runs from.
    var selectAnchor: String?
    /// The iPad's and iPhone's select mode: a tap on a page row toggles it instead of opening it.
    var selectingPages = false
    /// The search palette (Cmd+K, the rail's and the phone's search buttons) and what is typed in it.
    var searchOpen = false
    var searchQuery = ""
    /// The task whose detail sheet is open.
    var taskDetailId: String?
    /// The picker the task sheet opens on (a page task line's flag, due date or assignee chip); taken when the sheet appears.
    var taskDetailPick: TaskPick?
    /// The task views' filters, sort and group (kept while the app runs; another workspace starts clean).
    let tv = TaskViewState()
    /// The workspace's saved task views (`SavedViews.swift`).
    let views = SavedViewsModel()
    /// The task list on screen has something for Reset to put back (one condition for every Reset control).
    var canResetTasks: Bool { tv.canReset(savedViewOpen: views.view(views.openedId) != nil) }
    /// Where a task filter menu opens from (a filter chip, "+ Filter", the ribbon's Filter); nil: the ribbon button.
    var taskMenuAnchor: String?
    /// The Tasks ribbon's "Move to page…" or "Make subtask of…" picker, for these tasks.
    var taskPick: TaskListPick?
    /// The tasks selected for a bulk action (`Bulk.swift`).
    let bulk = BulkSelection()
    /// Settings: the open section (nil: the list on phones, Profile on wide screens).
    var settingsSection: String?
    /// Settings shows the workspace's sections (General, Teams, Tags, Activity) instead of the person's.
    var settingsWorkspace = false
    /// Settings > Workspaces: nil shows the list; a workspace id its detail ("" = the open workspace).
    var wsDetail: String?
    /// The detail's tab: people, teams, tags, notebooks, general; "activity" shows the workspace's Activity.
    var wsTab = "people"
    /// The page panel shows the page's tasks instead of its comments.
    var pageTasksTab = false
    /// Where Settings' Back goes.
    var routeBeforeSettings: Route = .notes
    /// Sections open in the tree, kept on this device per person and workspace (`TreeExpansion.swift`).
    var expanded: Set<String> = []
    /// Workspace groups folded away in the notebook list (unified workspaces), kept on this device per person.
    var collapsedWorkspaces: Set<String> = []
    /// Whose stored tree state `expanded` holds (set once it is put back; changes are saved only then).
    @ObservationIgnored var expansionUser: String?
    var recentOpen = false
    /// Favourite pages, kept on this device ("<account>|<workspace>" → page ids), and whether their sidebar group is open.
    var favourites: [String: [String]] = [:]
    var favouritesOpen = true
    /// The SECTIONS heading folds its tree away (NotesPanel.tsx `Group`).
    var sectionsOpen = true
    /// The page outline beside long pages is hidden (the ribbon's Outline button), kept on this device.
    var outlineHidden = UserDefaults.standard.bool(forKey: "outlineHidden") {
        didSet { UserDefaults.standard.set(outlineHidden, forKey: "outlineHidden") }
    }
    /// The page canvas's zoom (View ▸ Zoom In / Out / Actual Size on the Mac).
    var zoom = 1.0
    /// F6 region cycling (`F6Regions.swift`): the region asked to take keyboard focus (the token changes on every ask) and the
    /// one that has it.
    var f6Target: F6Region?
    var f6Token = 0
    @ObservationIgnored var f6Current: F6Region?
    /// What the grouped task list on screen shows and the route it was registered under (the Tasks ribbon's Print).
    @ObservationIgnored var printBlocks: [TaskBlock] = []
    @ObservationIgnored var printRoute: Route?
    /// Phone: the notes drawer is open.
    var drawerOpen = false
    /// Phone: the notebook whose sections are listed (Notes → notebook → section → page); nil: all notebooks.
    var phoneNotebook: String?
    /// Recently opened pages, newest first (the sidebar's RECENT group).
    var recents: [String] = []
    /// Back / Forward (`NavBack.swift`); the version moves with it, so the buttons redraw.
    let history = NavHistory()
    var historyVersion = 0
    /// The phone layout is on screen (`AppShell` sets it).
    var phoneLayout = false
    /// The notebook shown in the sidebar when no page says which.
    var notebookId: String?
    /// Launched into the Tasks view last open: the screen puts its filters back when it first appears (`NavMemory.swift`).
    var launchTasks = false
    /// Launched into the page or section last open: checked against the tree once it is known (`NavMemory.swift`).
    @ObservationIgnored var launchCheck = false
    /// Whose place launch reopened (`NavMemory.launchUser`): another person signed in gets their own.
    @ObservationIgnored var launchUser: String?
    /// Frames of anchors (menu buttons, rows) in the shell's coordinate space.
    @ObservationIgnored var frames: [String: CGRect] = [:]
    @ObservationIgnored private var toastToken = 0

    init() {
        let defaults = UserDefaults.standard
        let preview = defaults.bool(forKey: "previewSignedIn")
        let state = LookData.state ?? ""
        #if os(iOS)
        // Known before the first place is recorded (`NavBack.swift`); the shell keeps it up to date.
        phoneLayout = mainScreenSize.width <= 760
        #endif
        if Bdd.on {
            // BDD mode: the sample notebook's Welcome page, its section open.
            let store = BddStore.shared
            route = .page(Bdd.startPage)
            notebookId = store.notebookId
            if let s = store.sectionOf(page: Bdd.startPage) { expanded = [s] }
        } else if preview {
            switch state {
            case "tasks-today", "empty-tasks-today", "quick-add": route = .tasks(.today)
            case "tasks-calendar", "ribbon-calendar": route = .tasks(.my)
            case "settings", "ribbon-settings": route = .settings
            case "page-tasks-panel": route = .page(LookData.pageId("tasks"))
            case "tasks-upcoming": route = .tasks(.upcoming)
            case "tasks-my": route = .tasks(.my)
            case "tasks-all", "empty-tasks-all", "saved-views": route = .tasks(.all)
            case "bulk-select", "tasks-select", "tasks-row-menu": route = .tasks(.my)
            case "empty-no-page", "notes-home", "empty-workspace-notes": route = .notes
            case "empty-section": route = .section("empty-section")
            // UI tests: a section's page list (the iPhone's Notes drill-down), for the swipe-left Delete.
            case "section-pages": route = .section("corpus")
            case "templates": route = .page(LookData.pageId("empty"))
            // The corpus page "blocks" has two headings (no strip); "canvas-boxes" has three, in three boxes, so the strip shows
            // ("document-page" keeps its headings in the legacy fragment, which the outline does not read).
            case "outline", "full-width": route = .page(LookData.pageId("canvas-boxes"))
            case "backlinks": route = .page(LookData.pageId("canvas-boxes"))
            case "empty-notebook": route = .notes
            case "trashed-page": route = .trashedPage(LookData.pageId("canvas-boxes"), "Quarterly plan")
            case "page-not-found": route = .page(LookData.pageId("not-found"))
            case "edit-caret", "edit-selection", "edit-new-box", "edit-link", "ribbon-page-active", "slash-menu", "table-tools", "code-language", "cursors": route = .page(LookData.pageId("sandbox"))
            default:
                if state.hasPrefix("page-") {
                    route = .page(LookData.pageId(String(state.dropFirst("page-".count))))
                } else {
                    route = .page(LookData.pageId(defaults.string(forKey: "page") ?? "canvas-boxes"))
                }
            }
            expanded = ["corpus", "empty-section"]
            notebookId = "look"
            if state != "" && !state.hasSuffix("canvas-boxes") && state != "sidebar" { recents = [LookData.pageId("canvas-boxes")] }
            if state == "ribbon-collapsed" { ribbonCollapsed = true }
            // Calendar is My Tasks shown as a calendar (docs/rewrite/tasks-workspaces-calendar.md §5).
            if state == "tasks-calendar" || state == "ribbon-calendar" { tv.presentation = .calendar }
            if state == "page-tasks-panel" { pageTasksTab = true; CommentsModel.shared.open = true }
            if state == "search" { searchOpen = true; searchQuery = "plan" }
            if state == "workspace-settings" { route = .settings; settingsSection = "workspace"; settingsWorkspace = true }
            if state == "teams-settings" { route = .settings; settingsSection = "teams"; settingsWorkspace = true }
            if state == "delete-account" || state == "delete-account-shared" { route = .settings; settingsSection = "profile" }
            if state.hasPrefix("settings-") { route = .settings; settingsSection = String(state.dropFirst("settings-".count)) }
            if state == "catchup-settings" { route = .settings; settingsSection = "notifications" }
            if state == "task-detail" { route = .tasks(.my); taskDetailId = "t-review" }
        } else {
            route = .notes
            if defaults.object(forKey: "sidebarOpen") != nil { sidebarOpen = defaults.bool(forKey: "sidebarOpen") }
            recents = defaults.stringArray(forKey: "recentPages") ?? []
            favourites = (defaults.dictionary(forKey: "favouritePages") as? [String: [String]]) ?? [:]
            restoreLaunchRoute()
        }
    }

    func open(page id: String) {
        route = .page(id)
        drawerOpen = false
        recents.removeAll { $0 == id }
        recents.insert(id, at: 0)
        if recents.count > 5 { recents.removeLast(recents.count - 5) }
        if !UserDefaults.standard.bool(forKey: "previewSignedIn") {
            UserDefaults.standard.set(recents, forKey: "recentPages")
        }
    }

    /// Phone look states that start with the drawer open, and the screen behind it (the references).
    func configurePhoneLook() {
        guard UserDefaults.standard.bool(forKey: "previewSignedIn"), let state = LookData.state else { return }
        switch state {
        case "sidebar-drawer", "empty-workspace-drawer", "empty-notebook", "loading-sidebar", "inline-rename":
            drawerOpen = true
            route = .notes
        case "menu-workspace", "menu-account", "menu-notebook", "menu-notebook-picker", "menu-section", "menu-page-row", "catchup-follow":
            drawerOpen = true
            route = .section("corpus")
        case "empty-workspace-notes":
            route = .notes
        case "search":
            route = .section("corpus")
        default: break
        }
    }

    func openSearch() {
        menu = nil
        taskDetailId = nil
        searchQuery = ""
        searchOpen = true
    }

    func closeSearch() { searchOpen = false }

    /// Something is open over the page (Esc on the Mac closes it).
    var hasOverlay: Bool { dialog != nil || sheet != nil || menu != nil || taskDetailId != nil || searchOpen }

    /// The task sheet's: closes its open picker and answers true, or answers false when none is open.
    @ObservationIgnored var closeTaskPicker: (() -> Bool)?

    func dismissTop() {
        if dialog != nil {
            dialog = nil
        } else if sheet != nil {
            sheet = nil
        } else if menu != nil {
            menu = nil
        } else if taskDetailId != nil {
            // A picker open in the task sheet closes first; the next Esc closes the sheet.
            if closeTaskPicker?() != true { taskDetailId = nil }
        } else if searchOpen {
            closeSearch()
        }
    }

    func openTask(_ id: String, pick: TaskPick? = nil) {
        menu = nil
        searchOpen = false
        taskDetailPick = pick
        taskDetailId = id
    }

    func toggleSidebar() {
        let open = !(sidebarOpen ?? true)
        sidebarOpen = open
        UserDefaults.standard.set(open, forKey: "sidebarOpen")
    }

    /// A short message at the bottom (the web's toast), for things the native preview can't do yet.
    func say(_ text: String, undo: (() -> Void)? = nil) {
        toastToken += 1
        let token = toastToken
        toast = text
        toastAction = undo.map { (label: "Undo", run: $0) }
        toastDismiss = nil
        toastAction2 = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + (undo == nil ? 2.6 : 6)) { [weak self] in
            if self?.toastToken == token { self?.toast = nil; self?.toastAction = nil }
        }
    }

    /// A toast that stays until it is used or closed: the new-version banner (the web's sticky "A new version is available").
    func sticky(_ text: String, action: (label: String, run: () -> Void), dismiss: @escaping () -> Void) {
        toastToken += 1
        toast = text
        toastAction = action
        toastDismiss = dismiss
        toastAction2 = nil
    }

    /// The return toast (the web's sticky mention / Catch up notice): its action, maybe a second one, and a close button.
    func notice(_ text: String, action: (label: String, run: () -> Void), secondary: (label: String, run: () -> Void)?) {
        toastToken += 1
        toast = text
        toastAction = action
        toastDismiss = {}
        toastAction2 = secondary
    }

    func clearToast() {
        toast = nil
        toastAction = nil
        toastDismiss = nil
        toastAction2 = nil
    }

    /// Tick or untick a task; ticking says so with Undo (the web's "Task completed" toast, not for repeating tasks).
    func toggleDone(_ task: CoreTask, _ session: SessionModel) {
        let done = session.isDone(task)
        Haptics.tap()
        session.setDone(task, !done)
        // Undo only when the full copy shows the task doesn't repeat: undoing a repeating task would reopen the next one.
        if !done, let detail = session.details[task.id], detail.recurrence == nil {
            say("Task completed") { session.setDone(task, false) }
        }
    }

    /// Open one of the sheets (sharing, history, Trash, lock). The corpus preview has no server: it says so.
    func openSheet(_ sheet: ShellSheet, _ session: SessionModel, _ what: String) {
        menu = nil
        if session.preview { notYet(what) } else { self.sheet = sheet }
    }

    /// Quick add (the web's Q): the dialog, with the page the task goes on and a day to start from. Viewers can't add.
    func openQuickAdd(_ session: SessionModel, pageId: String? = nil, due: String? = nil, text: String = "") {
        menu = nil
        searchOpen = false
        taskDetailId = nil
        // Not where the person can only view: a page's workspace, or every workspace the Tasks filter offers (§4).
        let viewer = pageId.map { session.workspaceNamed(session.workspaceOf(page: $0))?.role == "viewer" }
            ?? (!session.workspaces.isEmpty && session.quickAddTargets(tv.workspaces).workspaces.isEmpty)
        if !session.preview && viewer {
            say("You can only view this workspace.")
            return
        }
        sheet = .quickAdd(QuickAddSeed(pageId: pageId, dueDate: due, text: text))
    }

    func openSettings(_ section: String? = nil, workspace: Bool = false) {
        // The workspace's own settings (General, Members, Teams, Tags, Activity) now live in Settings > Workspaces.
        settingsWorkspace = false
        menu = nil
        searchOpen = false
        taskDetailId = nil
        if route != .settings { routeBeforeSettings = route }
        if workspace {
            let tabs = ["workspace": "general", "members": "people", "teams": "teams", "tags": "tags", "activity": "activity"]
            wsDetail = ""
            wsTab = tabs[section ?? ""] ?? "people"
            settingsSection = "workspaces"
        } else {
            if section == "workspaces" { wsDetail = nil }
            settingsSection = section
        }
        route = .settings
        drawerOpen = false
    }

    func notYet(_ what: String) {
        menu = nil
        say("\(what) isn’t in the native preview yet.")
    }
}

/// What the shell reads from the session: the real data, or the look data in corpus mode.
extension SessionModel {
    var shownTree: Tree? { Bdd.on ? BddStore.shared.tree : preview ? (LookData.state == "loading-sidebar" ? nil : LookData.tree) : tree }
    var shownTasks: [CoreTask] { Bdd.on ? BddStore.shared.tasks : preview ? LookData.tasks : tasks }
    var shownUser: User? { Bdd.on ? BddStore.shared.user : preview ? LookData.user : user }
    var shownWorkspaces: [Workspace] { Bdd.on ? [BddStore.shared.workspace] : preview ? LookData.workspaces : workspaces }
    var shownWorkspace: Workspace? { Bdd.on ? BddStore.shared.workspace : preview ? LookData.workspace : workspace }

    /// The notebook list's groups: one per workspace (in workspace order), its notebooks by position. Workspaces without a
    /// tree yet show empty, so their "New notebook" is reachable.
    var notebookGroups: [(workspace: Workspace, notebooks: [Notebook])] {
        if preview {
            return [(workspace: shownWorkspace ?? LookData.workspace, notebooks: shownTree.map { TreeIndex($0).notebooks } ?? [])]
        }
        return workspaces.map { ws -> (workspace: Workspace, notebooks: [Notebook]) in
            let nbs = workspaceTrees.first { $0.workspace.id == ws.id }?.tree.notebooks.sorted { $0.position < $1.position } ?? []
            return (workspace: ws, notebooks: nbs)
        }
    }

    /// Open tasks written on a page (the sidebar's count chips, the top bar's badge).
    func openTaskCount(page id: String) -> Int {
        shownTasks.filter { $0.pageId == id && !isDone($0) }.count
    }
}

private struct PhoneLayoutKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// The phone shell (≤ 760 pt wide): stacked boxes, no Hybrid inset, the phone's page bar.
    var phoneLayout: Bool {
        get { self[PhoneLayoutKey.self] }
        set { self[PhoneLayoutKey.self] = newValue }
    }
}

extension View {
    /// iOS 26 fades a scroll view's edges at the screen edge; the web has no such effect.
    @ViewBuilder func noEdgeEffect() -> some View {
        #if compiler(>=6.2) && os(iOS)
        if #available(iOS 26.0, *) { scrollEdgeEffectHidden(true, for: .all) } else { self }
        #else
        self
        #endif
    }

    /// Remember this view's frame in the shell's coordinate space (menus open from it).
    func anchor(_ id: String, _ shell: Shell) -> some View {
        background(GeometryReader { g in
            Color.clear
                .onAppear { shell.frames[id] = g.frame(in: .named("shell")) }
                .onChange(of: g.frame(in: .named("shell"))) { _, f in shell.frames[id] = f }
        })
    }
}

/// The signed-in iPad app: ribbon across the top, then rail, sidebar and the main area
/// (LOOK.md 3.1). Below 761 pt wide, the phone shell (`PhoneShell`).
struct AppShell: View {
    @Environment(SessionModel.self) private var session
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @State var shell = Shell()
    @FocusState private var region: F6Region?
    @AppStorage(PagesPanel.settingKey) private var pagesPanel = true
    let theme = Theme.shared

    /// My open tasks due today or overdue (the Today list): the app icon's badge.
    private var dueToday: Int { TaskBuckets(tasks: session.tasks, session: session).list(.today).count }

    #if os(iOS)
    /// Cmd-P on an iPad or iPhone keyboard: the Tasks list on screen, or the open page (the ribbon's Print).
    private func printHere() {
        guard !shell.hasOverlay else { return }
        if case .tasks = shell.route { shell.printTasks(session) } else if case .page = shell.route { shell.printPage(session) }
    }

    /// Cmd-F on an iPad or iPhone keyboard: find in the open page (`PageFind`); with no page open, the search over every page
    /// (the Mac's Edit > Find in Page…, MacCommands).
    private func findHere() {
        guard !shell.hasOverlay else { return }
        if case .page = shell.route { PageFind.shared.show() } else { shell.openSearch() }
    }

    /// Cmd-G / Shift-Cmd-G: the next or previous match on the open page (it opens the find bar when it is shut).
    private func findStep(_ by: Int) {
        guard !shell.hasOverlay, case .page = shell.route else { return }
        PageFind.shared.step(by)
    }
    #endif

    var body: some View {
        GeometryReader { geo in
            let width = geo.size.width
            let chrome = theme.chrome
            Group {
                #if os(iOS)
                if width <= 760 {
                    PhoneShell(width: width).overlay { TreeDragPreview() }
                } else {
                    desktop(width: width, chrome: chrome)
                }
                #else
                desktop(width: width, chrome: chrome)
                #endif
            }
            .frame(width: width, height: geo.size.height)
            .background(chrome.bgSidebar.color)
            #if os(iOS)
            .modifier(HistorySwipe(width: width, shell: shell, session: session))
            #endif
            .overlay { MenuLayer(width: width, height: geo.size.height).environment(\.phoneLayout, width <= 760) }
            .overlay { SearchLayer(width: width, height: geo.size.height).environment(\.phoneLayout, width <= 760) }
            .overlay { TaskDetailLayer(width: width, height: geo.size.height).environment(\.phoneLayout, width <= 760) }
            .overlay { DialogLayer(width: width, height: geo.size.height).environment(\.phoneLayout, width <= 760) }
            .overlay(alignment: .bottom) { OfflineBanner().environment(\.phoneLayout, width <= 760) }
            #if os(iOS)
            .background {
                Button("") { shell.openSearch() }.keyboardShortcut("k", modifiers: .command).opacity(0).accessibilityHidden(true)
                // Hide sidebar on a hardware keyboard (the web's Cmd+backslash).
                Button("") { shell.toggleSidebar() }.keyboardShortcut("\\", modifiers: .command).opacity(0).accessibilityHidden(true)
                // Back and Forward (a box being edited keeps these keys for itself).
                Button("") { shell.goHistory(back: true, session) }.keyboardShortcut("[", modifiers: .command).opacity(0).accessibilityHidden(true)
                Button("") { shell.goHistory(back: false, session) }.keyboardShortcut("]", modifiers: .command).opacity(0).accessibilityHidden(true)
                // Print (Cmd-P, hardware keyboard): the task list on screen, or the open page.
                Button("") { printHere() }.keyboardShortcut("p", modifiers: .command).opacity(0).accessibilityHidden(true)
                // Find in page (Cmd-F on an open page, as the Mac's Edit menu; elsewhere the search), then Cmd-G and Shift-Cmd-G
                // for the next and previous match.
                Button("") { findHere() }.keyboardShortcut("f", modifiers: .command).opacity(0).accessibilityHidden(true)
                Button("") { findStep(1) }.keyboardShortcut("g", modifiers: .command).opacity(0).accessibilityHidden(true)
                Button("") { findStep(-1) }.keyboardShortcut("g", modifiers: [.command, .shift]).opacity(0).accessibilityHidden(true)
            }
            #else
            // The Mac's main menu has the shortcuts (MacCommands, View > Hide Sidebar is Cmd+backslash).
            .background {
                // Esc closes what is open on top (a dialog, a menu, the task sheet, the search), as the web does.
                if shell.hasOverlay {
                    Button("") { shell.dismissTop() }.keyboardShortcut(.cancelAction).opacity(0).accessibilityHidden(true)
                }
            }
            #endif
            // Over the whole shell; the reader takes no touches. It tells the toast where the bottom is.
            .overlay {
                GeometryReader { g in
                    ToastView(floor: g.frame(in: .global).maxY).frame(width: g.size.width, height: g.size.height, alignment: .bottom)
                }
            }
            .overlay(alignment: .topLeading) { BddReadout() }
            .modifier(ShellKeys(shell: shell))
            .task { if !ShotArgs.storeShots { shell.checkStoreVersion() } }
            .coordinateSpace(name: "shell")
        }
        .environment(shell)
        .background(GeometryReader { g in
            Color.clear.onAppear { if shell.sidebarOpen == nil { shell.sidebarOpen = g.size.width >= 900 } }
        })
        .onAppear {
            EditorFocus.shared.onTableMenu = { [weak shell] in shell?.menu = .tableMenu }
            EditorFocus.shared.onCodeMenu = { [weak shell] in shell?.menu = .codeLanguage }
            EditorFocus.shared.onTaskMenu = { [weak shell] in shell?.menu = .taskSplit }
            theme.systemDark = scheme == .dark
            ShellBridge.shared.attach(shell, session)
            if mainScreenSize.width <= 760 { shell.configurePhoneLook() }
            openLookMenu()
            shell.offerWelcome(session)
            if case .tasks = shell.route { shell.views.load(session) }
            if session.preview {
                if Bdd.on { shell.inbox.seed(BddStore.shared.notifications) }
                if LookData.state == "inbox" || CatchUpModel.lookState { shell.inbox.seedLook() }
            } else {
                shell.inbox.refresh(session, list: false)
                // Debug store screenshots (ShotArgs): no mention toast and no notification prompt over the shot.
                if !ShotArgs.storeShots {
                    // After "Create account": which account is signed in, with Sign out (the web's SignedInAsNotice).
                    if session.takeSignedUpNotice(), let email = session.user?.email {
                        shell.notice(L10n.loginSignedInAs(email: email), action: (label: L10n.loginSignedInAsSignOut, run: { session.signOut() }), secondary: nil)
                    } else {
                        MentionNotice.check(session, shell)
                    }
                    AppBadge.askOnce()
                }
                session.registerPush()
                ErrorReports.shared.flush(session)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .pushTokenChanged)) { _ in session.registerPush() }
        .onReceive(NotificationCenter.default.publisher(for: .errorReportsPending)) { _ in ErrorReports.shared.flush(session) }
        .onChange(of: scheme) { _, s in theme.systemDark = s == .dark }
        // The bell's count: when the app comes to the front, when the inbox opens, and every 60 s while it is in front.
        .onReceive(Timer.publish(every: 60, on: .main, in: .common).autoconnect()) { _ in
            if scenePhase == .active { shell.inbox.refresh(session, list: shell.menu == .inbox) }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active, !session.preview else { return }
            shell.inbox.refresh(session, list: shell.menu == .inbox)
            // Mentions since this device last showed them (the Mac has no push; at most once per 30 s).
            if !ShotArgs.storeShots { MentionNotice.check(session, shell) }
            AppBadge.set(dueToday)
        }
        #if os(iOS)
        // The Today widget's snapshot follows the task list; shares from the Share Extension are taken once the app is in front
        // and the workspace is loaded (Sources/iOS/Extras.swift).
        .modifier(IOSExtras(shell: shell, session: session))
        #endif
        // The optional app lock (Settings > Security > This device), iPad, iPhone and Mac.
        .modifier(AppLockOverlay())
        .onChange(of: session.user?.id) { _, _ in
            shell.inbox.reset()
            shell.inbox.refresh(session, list: false)
            MentionNotice.check(session, shell)
        }
        // The app icon's badge follows the tasks due today or overdue.
        .onChange(of: dueToday, initial: true) { _, n in
            if !session.preview { AppBadge.set(n) }
        }
        .onDisappear { if !session.preview { AppBadge.set(0) } }
        // While the locked pages are unlocked: only the person's activity keeps them so (a keep-alive at most once a minute), and
        // after 5 minutes without any they lock (the web's rule, `LockIdleRule`). An open locked page no longer stays readable on a
        // device left alone.
        .task(id: session.locksOpen) {
            guard session.locksOpen, !session.preview else { return }
            LockIdleWatch.install()
            LockIdleWatch.unlocked()
            while !_Concurrency.Task.isCancelled {
                try? await _Concurrency.Task.sleep(nanoseconds: UInt64(LockIdleRule.tick * 1_000_000_000))
                if _Concurrency.Task.isCancelled || !session.locksOpen { break }
                switch LockIdleWatch.step() {
                case .lock: session.lockNow()
                case .keepAlive: session.keepLocksAlive()
                case .wait: break
                }
            }
        }
        #if os(iOS)
        // Locked pages lock when the app goes to the background (as the web locks on background).
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { session.lockNow() }
        }
        #else
        .modifier(MacAutoLock(session: session))
        // The main menu's commands reach this window's shell (MacCommands): the key window's, another's once it closes.
        .focusedSceneValue(\.windowShell, shell)
        .modifier(MacWindowBridge(shell: shell, session: session))
        #endif
        .modifier(ShellRouting(shell: shell, session: session))
        .modifier(TreeExpansionMemory(shell: shell, session: session))
        // Local-first sync (M7): to the front and every 45 s while in front (`OfflineSync.swift`).
        .modifier(OfflineSyncDriver(session: session))
        // Catch up: the tab's count, the return toast, the 3-second seen rule (`CatchUp.swift`).
        .modifier(CatchUpDriver(shell: shell, session: session))
    }

    /// The iPad's and the Mac's layout: ribbon across the top, then rail, sidebar and the main area.
    private func desktop(width: CGFloat, chrome: Palette) -> some View {
        VStack(spacing: 0) {
            Group {
                if shell.ribbonCollapsed {
                    CollapsedRibbon()
                } else {
                    Ribbon(width: width)
                }
            }
            .f6Region(.ribbon, $region)
            HStack(spacing: 0) {
                Rail().f6Region(.rail, $region)
                // Settings below about 1100 pt gets the room the notes tree would take (the web's settings page has no tree).
                if shell.sidebarOpen ?? (width >= 900), !(shell.route == .settings && width < 1100) {
                    let twoPanels = PagesPanel.shows(shell, width: width, setting: pagesPanel)
                    HStack(spacing: 0) {
                        ResizableSidebar(chrome: chrome)
                        if twoPanels {
                            ResizablePagesPanel(chrome: chrome)
                        }
                    }
                    .environment(\.sidebarFolded, !twoPanels)
                    // The panels' resize handles reach over their right borders: above the main area.
                    .zIndex(1)
                    .f6Region(.sidebar, $region)
                }
                MainArea(width: width)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .f6Region(.main, $region)
            }
        }
        .overlay { TreeDragPreview() }
        .onChange(of: shell.f6Token) { _, _ in region = shell.f6Target }
        .onChange(of: region) { _, r in shell.f6Current = r }
    }

    /// Look states that show a menu open (CI screenshots).
    private func openLookMenu() {
        let menus: [String: Shell.Menu] = [
            "menu-account": .account, "menu-notebook-picker": .notebookPicker,
            "menu-notebook": .notebookOptions, "menu-page-options": .pageOptions,
            "menu-section": .section("corpus"), "menu-page-row": .pageRow(LookData.pageId("canvas-boxes")),
            "ribbon-menu-block": .blockType, "ribbon-menu-text-colour": .textColor, "ribbon-menu-highlight": .highlight,
            "inbox": .inbox, "presence": .presence, "ribbon-menu-task": .taskSplit, "ribbon-menu-page-colour": .pageColor, "ribbon-menu-rule-lines": .ruleLines, "saved-views": .savedViews,
            "catchup": .inbox, "catchup-empty": .inbox, "catchup-follow": .notebookOptions,
        ]
        guard session.preview, let state = LookData.state else { return }
        if state == "bulk-select" {
            shell.bulk.active = true
            shell.bulk.ids = Set(LookData.tasks.filter { $0.dueDate != nil }.prefix(2).map { $0.id })
        }
        // "Select tasks" mode with nothing picked, and a task row's due-date menu open at its chip.
        if state == "tasks-select" { shell.bulk.startSelectMode() }
        if state == "tasks-row-menu", let t = LookData.tasks.first(where: { $0.dueDate != nil }) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { shell.menu = .taskRow(t.id, .due) }
        }
        if state == "saved-views" {
            shell.views.load(session)
            if let v = shell.views.view("v-urgent") { shell.views.open(v, shell, session) }
        }
        if let menu = menus[state], !(state == "saved-views" && mainScreenSize.width <= 760) { DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { shell.menu = menu } }
        // Native-only dialogs (the web's dialogs have no reference shot).
        let corpus = LookData.pageId("canvas-boxes")
        let dialogs: [String: () -> Void] = [
            "dialog-new-section": { shell.newSection(in: "look", parent: nil, session) },
            "dialog-new-subsection": { shell.newSection(in: "look", parent: session.shownTree?.sections.first(where: { $0.id == "corpus" }), session) },
            "dialog-new-notebook": { shell.newNotebook(session) },
            "dialog-print-section": { shell.sheet = .printChoice(.section, "corpus") },
            "dialog-move-page": { shell.move(.page, corpus, session) },
            "dialog-move-section": { shell.move(.section, "empty-section", session) },
            "dialog-delete-notebook": { shell.delete(.notebook, "look", session) },
            "inline-rename": { shell.rename(.page, corpus, session) },
            "shortcuts-overlay": { shell.sheet = .shortcuts },
            "dialog-copy-page": { shell.copyTo(corpus, session) },
        ]
        if state == "quick-add" { DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { shell.openQuickAdd(session) } }
        // The sharing dialog with the public link on, and the delete-account sheet with a preview (corpus mode has no server).
        if state == "share-link" { DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { shell.sheet = .sharePage(corpus) } }
        if state == "delete-account" || state == "delete-account-shared" { DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { shell.sheet = .deleteAccount } }
        // The Trash with demo pages, sections and tasks (TrashCard reads LookData.trashEntries / trashedTasks).
        if state == "trash" { DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { shell.sheet = .trash } }
        if state == "feedback" {
            shell.feedbackDraft = "The new page colours are lovely. Could the grid be a little fainter?"
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { shell.sheet = .feedback }
        }
        if let open = dialogs[state] { DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { open() } }
    }
}

/// The route's screen, on the chrome's `--bg`.
struct MainArea: View {
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    let theme = Theme.shared

    var body: some View {
        Group {
            switch shell.route {
            case let .page(id):
                PageScreen(pageId: id).id(id)
            case let .tasks(list):
                TasksScreen(list: list)
            case .settings:
                SettingsScreen()
            case .notes:
                NotesHome()
            case let .section(id):
                SectionScreen(sectionId: id)
            case let .trashedPage(id, title):
                TrashedPageScreen(pageId: id, title: title).id(id)
            }
        }
        .background(theme.chrome.bg.color)
    }
}

/// The web's toast: bottom centre, `--bg-inverse`, radius 12.
struct ToastView: View {
    @Environment(Shell.self) private var shell
    let theme = Theme.shared
    /// The bottom of the space the toast is in (global).
    var floor: CGFloat = 0

    /// Above the select bar while one is up, else 20 from the bottom.
    private var lift: CGFloat {
        guard let top = SelectBarPlace.shared.top else { return 20 }
        return max(20, floor - top + 8)
    }

    var body: some View {
        if let text = shell.toast {
            let p = theme.chrome
            HStack(spacing: 12) {
                Text(text).font(.web(13.5)).foregroundStyle(p.textInverse.color)
                if let action = shell.toastAction {
                    Button {
                        action.run()
                        shell.clearToast()
                    } label: {
                        Text(action.label).font(.web(13.5, 600)).foregroundStyle(p.accentInverse.color).padding(.horizontal, 6).padding(.vertical, 2)
                    }
                    .buttonStyle(.plain)
                    if let second = shell.toastAction2 {
                        Button {
                            second.run()
                            shell.clearToast()
                        } label: {
                            Text(second.label).font(.web(13.5, 500)).foregroundStyle(p.textInverse.color.opacity(0.8)).padding(.horizontal, 6).padding(.vertical, 2)
                        }
                        .buttonStyle(.plain)
                    }
                    if let dismiss = shell.toastDismiss {
                        Button {
                            dismiss()
                            shell.clearToast()
                        } label: {
                            Icon("x", 14, p.textInverse.color).padding(6)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Dismiss")
                    }
                }
            }
            .padding(.vertical, 10)
            .padding(.leading, 16)
            .padding(.trailing, shell.toastAction == nil ? 16 : 10)
            .background(p.bgInverse.color, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .shadowLg(p)
            .coversCanvas(shell.toastAction != nil)
            .padding(.bottom, lift)
            .transition(.opacity)
            .allowsHitTesting(shell.toastAction != nil)
        }
    }
}
