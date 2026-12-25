import SwiftUI
#if os(macOS)
import AppKit
#endif

/// The shell's keys with a hardware keyboard: F6, Esc, and the web's plain keys (`?`, Q, N, "G then …"; useShortcuts.ts).
/// Like the web the plain keys are ignored while a text field has the key (the field takes the character first) and while a dialog,
/// menu, sheet, task or the search is open. The shell takes keyboard focus once, so the key has somewhere to land.
struct ShellKeys: ViewModifier {
    let shell: Shell
    @Environment(SessionModel.self) private var session
    @FocusState private var focused: Bool
    /// When G was pressed (a "G then …" shortcut is waiting for its second key).
    @State private var gAt: Date?

    func body(content: Content) -> some View {
        content
            .focusable()
            .focusEffectDisabled()
            .focused($focused)
            // After the first layout, so the focus system has the view (and a field that took the keyboard first keeps it).
            .onAppear { DispatchQueue.main.async { if !typing { focused = true } } }
            // F6 / Shift-F6: the next / previous region (`F6Regions.swift`).
            .onKeyPress(keys: [F6Regions.key]) { press in
                guard !shell.hasOverlay else { return .ignored }
                shell.cycleRegion(back: press.modifiers.contains(.shift))
                return .handled
            }
            #if os(iOS)
            // Cmd-Z / Shift-Cmd-Z while the shell has the keyboard (no box, no text field and not the canvas: the shell's focus
            // takes it back after the canvas did, as after a picture dragged onto the canvas): the page's one undo, as the
            // canvas's and the boxes' own Cmd-Z.
            .onKeyPress(characters: CharacterSet(charactersIn: "zZ"), phases: .down) { press in
                guard press.modifiers.contains(.command), press.modifiers.isDisjoint(with: [.control, .option]),
                      !shell.hasOverlay else { return .ignored }
                let redo = press.modifiers.contains(.shift)
                BddTrace.note("shellKey")
                let focus = EditorFocus.shared
                guard redo ? focus.canRedo : focus.canUndo else { return .ignored }
                if redo { focus.redo() } else { focus.undo() }
                return .handled
            }
            #endif
            // Esc stops following a collaborator (the "Following X" chip's Stop does the same).
            .onKeyPress(.escape) {
                // Esc cancels a pending task cut (nothing moves) and drops the note's task picks (TaskModel.swift).
                let nt = NoteTasks.shared
                if !shell.hasOverlay, !nt.cut.isEmpty || !nt.picked.isEmpty || nt.sticky {
                    if !nt.cut.isEmpty { MediaHub.shared.session?.cancelTaskCut() }
                    nt.clearPicks()
                    return .handled
                }
                // Esc ends the Tasks screen's "Select tasks" mode (or a selection).
                if !shell.hasOverlay, shell.bulk.active {
                    shell.bulk.end()
                    return .handled
                }
                guard !shell.hasOverlay, !typing, CanvasNav.shared.following != nil else { return .ignored }
                CanvasNav.shared.stopFollowing()
                return .handled
            }
            // The web's single keys and "G then …" (useShortcuts.ts, commands.tsx): ? shortcuts, Q new task, N new page,
            // G T/M/U/E/A/N/R/S to Today, My Tasks, Upcoming, Team, All tasks, Notes, Trash, Settings; G C shows Tasks as a calendar or a list.
            .onKeyPress(phases: .down) { press in
                guard press.modifiers.isDisjoint(with: [.command, .control, .option]) else { gAt = nil; return .ignored }
                // J / K with no task row focused: the task list focuses its first (or last) row (the web's tasks.list.next/prev).
                let ch = press.characters.lowercased()
                if ch == "j" || ch == "k", gAt == nil, !shell.hasOverlay, !typing, case .tasks = shell.route {
                    NotificationCenter.default.post(name: .nvTaskListFocus, object: nil, userInfo: ["down": ch == "j"])
                    return .handled
                }
                guard !shell.hasOverlay, !typing, let id = command(press.characters.lowercased()) else { return .ignored }
                if id == "g" { return .handled }
                guard PaletteCommands.available(session, shell).contains(where: { $0.id == id }) else { return .ignored }
                PaletteCommands.run(id, shell, session)
                return .handled
            }
    }

    /// The command for a key, following a pending G (1.2 s, as the web's sequence timeout); "g" starts a sequence.
    private func command(_ key: String) -> String? {
        let after = gAt.map { Date().timeIntervalSince($0) < 1.2 } ?? false
        gAt = nil
        if after, let id = ShellKeyMap.afterG[key] { return id }
        if key == "g" { gAt = Date(); return "g" }
        return ShellKeyMap.single[key]
    }

    /// A text field or the page editor has the keyboard: the web ignores `?` then.
    private var typing: Bool {
        #if os(macOS)
        // The responder decides (a box is an NSTextView): `EditorFocus` keeps the last box after the caret has left it.
        return NSApp.keyWindow?.firstResponder is NSText
        #else
        return EditorFocus.shared.active
        #endif
    }
}

/// The web's plain-key shortcuts (src/components/shell/commands.tsx) as palette command ids. The palette, the Q badge and
/// Settings > Keyboard shortcuts show the same keys. G V opens the open workspace's Activity (Settings > Workspaces).
extension Notification.Name {
    /// J or K reached the shell: the task list on screen focuses a row.
    static let nvTaskListFocus = Notification.Name("nvTaskListFocus")
}

enum ShellKeyMap {
    static let single: [String: String] = ["?": "app.shortcuts", "q": "tasks.new", "n": "pages.new"]
    static let afterG: [String: String] = [
        "t": "nav.today", "m": "nav.my", "u": "nav.upcoming", "e": "nav.team", "a": "nav.all",
        "c": "tasks.presentation", "n": "nav.notes", "v": "nav.activity", "r": "nav.trash", "s": "nav.settings",
    ]
}
