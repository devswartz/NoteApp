import AppKit
import SwiftUI

/// The Mac's main menu (File, Edit, Format, View, Go, Window, Help) with the web's desktop shortcuts
/// (src/platform/tauri/shortcuts.ts, src/components/shell/commands.tsx). The window's shell is reached through
/// `ShellBridge` (the key window's, `MacWindowBridge`); editor commands go to the focused box (`EditorFocus`).
struct MacCommands: Commands {
    private var bridge: ShellBridge { .shared }
    private var focus: EditorFocus { .shared }
    /// The key window's shell (AppShell publishes it); the bridge's last attached one when no window is key.
    @FocusedValue(\.windowShell) private var windowShell: Shell?
    private var viewShell: Shell? { windowShell ?? bridge.shell }
    /// A dialog, menu, sheet, task or the search is open: like the web (`useShortcuts`, `isBlocked`), the window's
    /// commands wait until it is closed (Esc closes it).
    private var blocked: Bool { viewShell?.hasOverlay ?? false }
    /// A page is open in the window (Share Page…, Version History…, Export as PDF… are dimmed otherwise).
    private var pageOpen: Bool {
        guard let shell = viewShell, case .page = shell.route else { return false }
        return true
    }
    /// Print… has something to print: the open page or the task list on screen (no printout of the Calendar, Notes or
    /// Settings on the Mac yet, so Print… is dimmed there instead of saying "Open a page first.").
    private var canPrint: Bool {
        guard let shell = viewShell else { return false }
        switch shell.route {
        case .page, .tasks: return true
        default: return false
        }
    }

    /// The page's box being edited (or a task title in it) has the keyboard, not another text field (Quick Add, a rename,
    /// the search, the task sheet). `EditorFocus` keeps the last box after the caret left it, so the responder decides.
    private var boxHasKeyboard: Bool {
        guard focus.active else { return false }
        if focus.titleUndo?.isEditing() == true { return true }
        guard let responder = NSApp.keyWindow?.firstResponder else { return false }
        return responder === (focus.box as AnyObject?)
    }

    /// Cmd-K in the box with the keyboard edits a link: text is selected or the caret is in a link. A task title being
    /// typed in goes by its own selection (the title's field editor has the keyboard then, not the box): with only a
    /// caret Cmd-K opens the search, as everywhere else.
    private var linkKeyEditsLink: Bool {
        if focus.titleUndo?.isEditing() == true {
            let selected = (NSApp.keyWindow?.firstResponder as? NSText)?.selectedRange.length ?? 0
            return LinkKey.editsLink(hasSelection: selected > 0, caretInLink: false)
        }
        guard let box = focus.box as? MacBoxView, NSApp.keyWindow?.firstResponder === box else { return true }
        return LinkKey.editsLink(hasSelection: box.hasSelection, caretInLink: box.caretInLink)
    }

    /// Another text field has the keyboard: its own undo, formatting and Cmd-K stay its own.
    private var typingElsewhere: Bool {
        !boxHasKeyboard && NSApp.keyWindow?.firstResponder is NSText
    }

    private func undoRedo(redo: Bool) {
        if !typingElsewhere, redo ? focus.canRedo : focus.canUndo {
            if redo { focus.redo() } else { focus.undo() }
        } else {
            NSApp.sendAction(Selector((redo ? "redo:" : "undo:")), to: nil, from: nil)
        }
    }

    /// A Format command for the box being edited (nothing when the keyboard is elsewhere).
    private func format(_ name: String, _ args: [String: Any] = [:]) {
        guard boxHasKeyboard else { return }
        focus.run(name, args)
    }

    var body: some Commands {
        // App > Settings
        // The direct-download build only (a build from the store updates through the store).
        #if !APP_STORE
        CommandGroup(after: .appInfo) {
            if SelfUpdater.active {
                Button("Check for Updates…") { Task { await SelfUpdater.shared.check(interactive: true) } }
            }
        }
        #endif
        CommandGroup(replacing: .appSettings) {
            Button("Settings…") { bridge.openSettings() }.keyboardShortcut(",", modifiers: .command)
        }

        // File (the desktop app's menu.rs and shortcuts.ts: New Page ⌘N, New Task ⇧⌘T, Print ⌘P, Quick Capture ⌥⌘N).
        CommandGroup(replacing: .newItem) {
            Group {
                Button("New Page") { bridge.newPage() }.keyboardShortcut("n", modifiers: .command)
                Button("New Section") { bridge.newSection() }.keyboardShortcut("n", modifiers: [.command, .shift])
                // No shortcut: ⌥⌘N is Quick Capture (the web's New notebook… has none either).
                Button("New Notebook…") { bridge.newNotebook() }
                Button("New Task") { bridge.newTask() }.keyboardShortcut("t", modifiers: [.command, .shift])
            }
            .disabled(blocked)
            // The global hot key (MacMenuBar) takes ⌥⌘N first, from any app; the item shows it, and works without the hot key.
            Button(L10n.menuQuickCapture) { MacMenuBar.shared.quickCapture() }.keyboardShortcut("n", modifiers: [.command, .option])
            Divider()
            Group {
                Button("Share Page…") { bridge.sharePage() }.disabled(!pageOpen)
                Button("Version History…") { bridge.versionHistory() }.disabled(!pageOpen)
                Button("Trash…") { bridge.showTrash() }
                Button("Lock Pages Now") { bridge.lockPagesNow() }
            }
            .disabled(blocked)
            Divider()
            Button("Sign Out") { bridge.signOut() }
        }

        // File > Print (Cmd-P) and Export as PDF: the open page, or the task list on screen.
        CommandGroup(replacing: .printItem) {
            Button("Print…") { bridge.printPage() }.keyboardShortcut("p", modifiers: .command).disabled(blocked || !canPrint)
            Button("Export as PDF…") { bridge.exportPDF() }.disabled(blocked || !pageOpen)
        }

        // Edit
        // Undo and Redo: the page's one undo (`PageHistory`, core's `LivePage.undo()`: text, ink and boxes). A text field that has
        // the keyboard (the sidebar's rename, search, Quick Add) keeps its own.
        // In a Group: the body has more than the 10 items the Xcode 26 SDK's CommandsBuilder takes (Xcode 27 has no limit).
        Group {
            CommandGroup(replacing: .undoRedo) {
                Button("Undo") { undoRedo(redo: false) }.keyboardShortcut("z", modifiers: .command)
                Button("Redo") { undoRedo(redo: true) }.keyboardShortcut("z", modifiers: [.command, .shift])
            }
            CommandGroup(after: .textEditing) {
                // Find: in the open page (a find bar over its boxes, as the browser's find); elsewhere the search palette. ⇧⌘F and
                // ⌘K are the search over every page.
                Button(L10n.menuFindInPage) { if pageOpen { PageFind.shared.show() } else { bridge.search() } }
                    .keyboardShortcut("f", modifiers: .command).disabled(blocked)
                Button(L10n.menuFindNext) { PageFind.shared.step(1) }.keyboardShortcut("g", modifiers: .command).disabled(blocked || !pageOpen)
                Button(L10n.menuFindPrevious) { PageFind.shared.step(-1) }.keyboardShortcut("g", modifiers: [.command, .shift]).disabled(blocked || !pageOpen)
            }
        }

        // Format: the web's editor keys (crates/nv-editor keymap.rs, src/editor/Toolbar.tsx). While a box has the keyboard
        // it takes these keys itself first (MacBoxView.performKeyEquivalent); the items are for the menu, and show them.
        CommandMenu("Format") {
            Group {
                Button("Bold") { format("toggleMark", ["mark": "bold"]) }.keyboardShortcut("b", modifiers: .command)
                Button("Italic") { format("toggleMark", ["mark": "italic"]) }.keyboardShortcut("i", modifiers: .command)
                Button("Underline") { format("toggleMark", ["mark": "underline"]) }.keyboardShortcut("u", modifiers: .command)
                Button("Strikethrough") { format("toggleMark", ["mark": "strike"]) }.keyboardShortcut("s", modifiers: [.command, .shift])
                Button(L10n.menuHighlight) { format("toggleMark", ["mark": "highlight"]) }.keyboardShortcut("h", modifiers: [.command, .shift])
                Button(L10n.menuInlineCode) { format("toggleMark", ["mark": "code"]) }.keyboardShortcut("e", modifiers: .command)
                Button(L10n.menuClearFormatting) { format("clearFormatting") }
            }
            .disabled(!focus.active)
            Divider()
            Group {
                Button("Normal Text") { format("setParagraph") }.keyboardShortcut("0", modifiers: [.command, .option])
                Button("Heading 1") { format("toggleHeading", ["level": 1]) }.keyboardShortcut("1", modifiers: [.command, .option])
                Button("Heading 2") { format("toggleHeading", ["level": 2]) }.keyboardShortcut("2", modifiers: [.command, .option])
                Button("Heading 3") { format("toggleHeading", ["level": 3]) }.keyboardShortcut("3", modifiers: [.command, .option])
                Button("Quote") { format("toggleQuote") }.keyboardShortcut("b", modifiers: [.command, .shift])
                Button("Code Block") { format("toggleCodeBlock") }.keyboardShortcut("c", modifiers: [.command, .option])
            }
            .disabled(!focus.active)
            Divider()
            Group {
                Button("Bulleted List") { format("toggleBulletList") }.keyboardShortcut(".", modifiers: .command)
                Button("Numbered List") { format("toggleOrderedList") }.keyboardShortcut("7", modifiers: [.command, .shift])
                Button(L10n.menuChecklist) { format("toggleChecklist") }.keyboardShortcut("9", modifiers: [.command, .shift])
                // While a box is edited ⌘[ ⌘] are Outdent and Indent (as on the web); otherwise Go ▸ Back and Forward.
                Button("Indent") { format("indent") }.keyboardShortcut(focus.active ? KeyboardShortcut("]", modifiers: .command) : nil)
                Button("Outdent") { format("outdent") }.keyboardShortcut(focus.active ? KeyboardShortcut("[", modifiers: .command) : nil)
                // ⌘1 too: the box takes it before Go > Today while it has the keyboard.
                Button("Turn into Task") { format("convertToTask") }.keyboardShortcut(.return, modifiers: .command)
            }
            .disabled(!focus.active)
            Divider()
            // As the web: Cmd-K is Link while a box is being edited with text selected or the caret in a link (`LinkKey`),
            // else it opens (or closes) the search.
            Button("Link…") {
                if boxHasKeyboard, linkKeyEditsLink {
                    focus.openLinkEditor()
                } else if !typingElsewhere || viewShell?.searchOpen == true {
                    viewShell.map { $0.searchOpen ? $0.closeSearch() : $0.openSearch() }
                }
            }.keyboardShortcut("k", modifiers: .command)
        }

        // Insert: the ribbon's Image and File attachment, with the picture's source named. Into the box being edited, or with
        // none, into a new box on the page (`EditorFocus.addBox`).
        CommandMenu(L10n.menuInsert) {
            Group {
                Button(L10n.menuPictureFromPhotos) { MediaHub.shared.pick(.image, source: .photos, into: focus.box) }
                Button(L10n.menuPictureFromFile) { MediaHub.shared.pick(.image, source: .files, into: focus.box) }
                Button(L10n.menuFileAttachment) { MediaHub.shared.pick(.file, into: focus.box) }
            }
            .disabled(blocked || !(focus.active || focus.canAddBox))
        }

        // View
        // Not in the `.sidebar` placement: SwiftUI ties that group to the system's sidebar (NavigationSplitView and the
        // `toggleSidebar:` action), which this window has not got (its sidebar is the shell's own, `ResizableSidebar`), so the
        // items there did nothing. Our own group in the View menu runs them.
        // In a Group (as Edit above): the body has more than the 10 items the Xcode 26 SDK's CommandsBuilder takes.
        Group {
            CommandGroup(replacing: .sidebar) {}
            CommandGroup(before: .toolbar) {
                // One sidebar item, ⌘\ (menu.rs "Toggle Sidebar"), named for what it will do.
                Button(viewShell?.sidebarOpen == false ? L10n.menuShowSidebar : L10n.menuHideSidebar) { viewShell?.toggleSidebar() }
                    .keyboardShortcut("\\", modifiers: .command)
                Button(viewShell?.ribbonCollapsed == true ? L10n.menuShowRibbon : L10n.menuHideRibbon) { viewShell?.ribbonCollapsed.toggle() }
                    .keyboardShortcut("r", modifiers: [.command, .option])
                // Ctrl+F1 as well, as on the web and in Office.
                Button(L10n.menuToggleRibbon) { viewShell?.ribbonCollapsed.toggle() }
                    .keyboardShortcut(Self.f1, modifiers: .control)
                Toggle("Full Width", isOn: Binding(get: { FullWidth.shared.on }, set: { FullWidth.shared.on = $0 }))
                Divider()
                Button("Zoom In") { bridge.zoom(by: 1.1) }.keyboardShortcut("=", modifiers: .command).disabled(!InkTool.shared.inking)
                Button("Zoom Out") { bridge.zoom(by: 1 / 1.1) }.keyboardShortcut("-", modifiers: .command).disabled(!InkTool.shared.inking)
                Button("Actual Size") { bridge.zoomActual() }.keyboardShortcut("0", modifiers: .command).disabled(!InkTool.shared.inking)
                Divider()
                Menu("Theme") {
                    ForEach(ThemeMode.allCases, id: \.self) { mode in
                        Toggle(mode.label, isOn: Binding(get: { Theme.shared.mode == mode }, set: { if $0 { Theme.shared.mode = mode } }))
                    }
                }
            }
        }

        // Go (menu.rs GO and shortcuts.ts: ⌘1 Today … ⌘5 All Tasks, ⌘8 Notes). Calendar is part of Tasks: ⌘6 (the web's and Windows' key) shows the
        // Tasks view as a calendar or a list (docs/rewrite/tasks-workspaces-calendar.md §5).
        CommandMenu("Go") {
            Group {
                Button(L10n.historyBack) { bridge.goHistory(back: true) }.keyboardShortcut(focus.active ? nil : KeyboardShortcut("[", modifiers: .command))
                Button(L10n.historyForward) { bridge.goHistory(back: false) }.keyboardShortcut(focus.active ? nil : KeyboardShortcut("]", modifiers: .command))
                Divider()
                Button("Notes") { bridge.showNotes() }.keyboardShortcut("8", modifiers: .command)
                Button("Today") { bridge.showTasks(.today) }.keyboardShortcut("1", modifiers: .command)
                Button("Upcoming") { bridge.showTasks(.upcoming) }.keyboardShortcut("2", modifiers: .command)
                Button("My Tasks") { bridge.showTasks(.my) }.keyboardShortcut("3", modifiers: .command)
                Button(L10n.menuTeam) { bridge.showTasks(.team) }.keyboardShortcut("4", modifiers: .command)
                Button("All Tasks") { bridge.showTasks(.all) }.keyboardShortcut("5", modifiers: .command)
                Button(L10n.appleTasksPresentationCommand) { bridge.togglePresentation() }.keyboardShortcut("6", modifiers: .command)
                Divider()
                Button("Next Region") { bridge.cycleRegion(back: false) }.keyboardShortcut(F6Regions.key, modifiers: [])
                Button("Previous Region") { bridge.cycleRegion(back: true) }.keyboardShortcut(F6Regions.key, modifiers: .shift)
                Divider()
                Button("Search…") { bridge.search() }.keyboardShortcut("f", modifiers: [.command, .shift])
            }
            .disabled(blocked)
        }

        // Help
        CommandGroup(replacing: .help) {
            Button("Notivelo Help") {
                if let url = URL(string: SessionModel.production + "/support") { NSWorkspace.shared.open(url) }
            }
            Button("Keyboard Shortcuts") { bridge.openSettings("shortcuts") }.keyboardShortcut("/", modifiers: .command)
            Button("Send Feedback…") { bridge.sendFeedback() }
        }
    }

    /// The F1 key (NSF1FunctionKey).
    private static let f1 = KeyEquivalent(Character(UnicodeScalar(0xF704)!))
}

/// The menus go to the key window's shell (ShellBridge), and to another open window's once this one closes.
struct MacWindowBridge: ViewModifier {
    let shell: Shell
    let session: SessionModel
    @Environment(\.controlActiveState) private var active

    func body(content: Content) -> some View {
        content
            .onChange(of: active, initial: true) { _, state in
                if state == .key { ShellBridge.shared.attach(shell, session) }
            }
            .onDisappear { ShellBridge.shared.detach(shell) }
    }
}

/// The window's shell, for the main menu (`focusedSceneValue` in AppShell).
struct WindowShellKey: FocusedValueKey {
    typealias Value = Shell
}

extension FocusedValues {
    var windowShell: Shell? {
        get { self[WindowShellKey.self] }
        set { self[WindowShellKey.self] = newValue }
    }
}
