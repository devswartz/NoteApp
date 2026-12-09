import AppKit
import SwiftUI

/// The Mac's main menu (File, Edit, Format, View, Go, Window, Help) with the web's desktop shortcuts
/// (src/platform/tauri/shortcuts.ts, src/components/shell/commands.tsx). The window's shell is reached through
/// `ShellBridge`; editor commands go to the focused box (`EditorFocus`, which M6 part 2's box view registers with).
struct MacCommands: Commands {
    private var bridge: ShellBridge { .shared }
    private var focus: EditorFocus { .shared }
    /// The key window's shell (AppShell publishes it); the bridge's last attached one when no window is key.
    @FocusedValue(\.windowShell) private var windowShell: Shell?
    private var viewShell: Shell? { windowShell ?? bridge.shell }

    private func undoRedo(redo: Bool) {
        let typing = !focus.active && NSApp.keyWindow?.firstResponder is NSText
        if !typing, redo ? focus.canRedo : focus.canUndo {
            if redo { focus.redo() } else { focus.undo() }
        } else {
            NSApp.sendAction(Selector((redo ? "redo:" : "undo:")), to: nil, from: nil)
        }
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

        // File
        CommandGroup(replacing: .newItem) {
            Button("New Page") { bridge.newPage() }.keyboardShortcut("n", modifiers: .command)
            Button("New Section") { bridge.newSection() }.keyboardShortcut("n", modifiers: [.command, .shift])
            Button("New Notebook…") { bridge.newNotebook() }.keyboardShortcut("n", modifiers: [.command, .option])
            Button("New Task") { bridge.newTask() }.keyboardShortcut("t", modifiers: [.command, .shift])
            Divider()
            Button("Share Page…") { bridge.sharePage() }
            Button("Version History…") { bridge.versionHistory() }
            Button("Trash…") { bridge.showTrash() }
            Button("Lock Pages Now") { bridge.lockPagesNow() }
            Divider()
            Button("Sign Out") { bridge.signOut() }
        }

        // File > Print (Cmd-P) and Export as PDF: the open page.
        CommandGroup(replacing: .printItem) {
            Button("Print…") { bridge.printPage() }.keyboardShortcut("p", modifiers: .command)
            Button("Export as PDF…") { bridge.exportPDF() }
        }

        // Edit
        // Undo and Redo: the page's one undo (`PageHistory`, core's `LivePage.undo()`: text, ink and boxes). A text field that has
        // the keyboard (the sidebar's rename, search) keeps its own.
        CommandGroup(replacing: .undoRedo) {
            Button("Undo") { undoRedo(redo: false) }.keyboardShortcut("z", modifiers: .command)
            Button("Redo") { undoRedo(redo: true) }.keyboardShortcut("z", modifiers: [.command, .shift])
        }
        CommandGroup(after: .textEditing) {
            // Find is the search palette over every page (the boxes have no find bar of their own yet).
            Button("Find…") { bridge.search() }.keyboardShortcut("f", modifiers: .command)
        }

        // Format
        CommandMenu("Format") {
            Button("Bold") { focus.run("toggleMark", ["mark": "bold"]) }.keyboardShortcut("b", modifiers: .command)
            Button("Italic") { focus.run("toggleMark", ["mark": "italic"]) }.keyboardShortcut("i", modifiers: .command)
            Button("Underline") { focus.run("toggleMark", ["mark": "underline"]) }.keyboardShortcut("u", modifiers: .command)
            Button("Strikethrough") { focus.run("toggleMark", ["mark": "strike"]) }.keyboardShortcut("x", modifiers: [.command, .shift])
            Divider()
            Button("Normal Text") { focus.run("setParagraph") }.keyboardShortcut("0", modifiers: [.command, .option])
            Button("Heading 1") { focus.run("setHeading", ["level": 1]) }.keyboardShortcut("1", modifiers: [.command, .option])
            Button("Heading 2") { focus.run("setHeading", ["level": 2]) }.keyboardShortcut("2", modifiers: [.command, .option])
            Button("Heading 3") { focus.run("setHeading", ["level": 3]) }.keyboardShortcut("3", modifiers: [.command, .option])
            Button("Quote") { focus.run("toggleQuote") }
            Button("Code Block") { focus.run("toggleCodeBlock") }.keyboardShortcut("c", modifiers: [.command, .option])
            Divider()
            Button("Bulleted List") { focus.run("toggleBulletList") }
            Button("Numbered List") { focus.run("toggleOrderedList") }
            Button("Indent") { focus.run("indent") }.keyboardShortcut("]", modifiers: .command)
            Button("Outdent") { focus.run("outdent") }.keyboardShortcut("[", modifiers: .command)
            Button("Turn into Task") { focus.run("convertToTask") }
            Divider()
            // As the web: Cmd-K is Link while a box is being edited, else the search.
            Button("Link…") {
                if focus.active { focus.openLinkEditor() } else { bridge.search() }
            }.keyboardShortcut("k", modifiers: .command)
        }

        // View
        // Not in the `.sidebar` placement: SwiftUI ties that group to the system's sidebar (NavigationSplitView and the
        // `toggleSidebar:` action), which this window has not got (its sidebar is the shell's own, `ResizableSidebar`), so the
        // items there did nothing. Our own group in the View menu runs them.
        CommandGroup(replacing: .sidebar) {}
        CommandGroup(before: .toolbar) {
            Button("Toggle Sidebar") { viewShell?.toggleSidebar() }.keyboardShortcut("s", modifiers: [.command, .control])
            Button("Hide Sidebar") { viewShell?.toggleSidebar() }.keyboardShortcut("\\", modifiers: .command)
            Button("Toggle Ribbon") { viewShell?.ribbonCollapsed.toggle() }.keyboardShortcut("r", modifiers: [.command, .option])
            Toggle("Full Width", isOn: Binding(get: { FullWidth.shared.on }, set: { FullWidth.shared.on = $0 }))
            Divider()
            Button("Zoom In") { bridge.zoom(by: 1.1) }.keyboardShortcut("+", modifiers: .command).disabled(!InkTool.shared.inking)
            Button("Zoom Out") { bridge.zoom(by: 1 / 1.1) }.keyboardShortcut("-", modifiers: .command).disabled(!InkTool.shared.inking)
            Button("Actual Size") { bridge.zoomActual() }.keyboardShortcut("0", modifiers: .command).disabled(!InkTool.shared.inking)
            Divider()
            Menu("Theme") {
                ForEach(ThemeMode.allCases, id: \.self) { mode in
                    Toggle(mode.label, isOn: Binding(get: { Theme.shared.mode == mode }, set: { if $0 { Theme.shared.mode = mode } }))
                }
            }
        }

        // Go
        CommandMenu("Go") {
            Button("Notes") { bridge.showNotes() }.keyboardShortcut("8", modifiers: .command)
            Button("Today") { bridge.showTasks(.today) }.keyboardShortcut("1", modifiers: .command)
            Button("Upcoming") { bridge.showTasks(.upcoming) }.keyboardShortcut("2", modifiers: .command)
            Button("My Tasks") { bridge.showTasks(.my) }.keyboardShortcut("3", modifiers: .command)
            Button("All Tasks") { bridge.showTasks(.all) }.keyboardShortcut("5", modifiers: .command)
            Button("Calendar") { bridge.showCalendar() }.keyboardShortcut("6", modifiers: .command)
            Divider()
            Button("Next Region") { bridge.cycleRegion(back: false) }.keyboardShortcut(F6Regions.key, modifiers: [])
            Button("Previous Region") { bridge.cycleRegion(back: true) }.keyboardShortcut(F6Regions.key, modifiers: .shift)
            Divider()
            Button("Search…") { bridge.search() }.keyboardShortcut("f", modifiers: [.command, .shift])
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
