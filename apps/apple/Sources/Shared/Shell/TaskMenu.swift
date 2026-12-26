import NotiveloCore
import Observation
import SwiftUI

// The note's Task menu (docs/design/notes-task-dropdown.md; the web's src/editor/TaskMenu.tsx, v1.5.37): the arrow beside the
// ribbon's Task button (iPad, Mac), the Task menu button of the phone's floating toolbar, and the top of the phone's page ⋯
// menu. One list for all of them, in the web's order and groups:
//
//   1  Make task (⌘↩) · New task · Plain checkbox
//   2  Select tasks / Done selecting · Select all tasks on page (⇧⌘A)
//   3  Add subtask · Add checklist (a subtask: Make checklist item), for the current task
//   4  Cut (⌘X) · Copy (⌘C) · Paste task (⌘V) · Copy link: the picked lines, else the current task
//   5  Break free from page · Move to page…
//   6  Show completed tasks (a toggle, per page, on this device)
//   7  Open in Tasks (All tasks filtered to this page)
//
// Every item runs a command that already exists (the line's ⋯ menu, the bulk bar, the task clipboard: TaskModel.swift).
// Items that don't apply stay visible, greyed, and say why (`help`).

/// "Show completed tasks", off: the page's completed task lines and their notes are hidden. Per page, on this device
/// (the web's kv `noteapp.hideDoneTasks`).
@Observable
final class HideDoneTasks {
    static let shared = HideDoneTasks()
    private static let key = "noteapp.hideDoneTasks"
    private(set) var pages: Set<String> = Set(UserDefaults.standard.stringArray(forKey: HideDoneTasks.key) ?? [])

    private init() {}

    func isOn(_ page: String) -> Bool { pages.contains(page) }

    func set(_ page: String, hide: Bool) {
        if hide { pages.insert(page) } else { pages.remove(page) }
        UserDefaults.standard.set(Array(pages).sorted(), forKey: Self.key)
    }
}

/// "The current task" of a box: the task line whose title has the keyboard, else a selected task line, else the task whose
/// notes the caret is in.
enum CurrentTask {
    static func of(_ s: EditorSession) -> String? {
        if let id = s.state().focusTaskId { return id }
        if let id = s.selectedTaskIds().first { return id }
        let place = s.taskPlace()
        return place.parentTaskId ?? place.afterTaskId
    }
}

/// One item of the Task menu.
private struct TaskMenuEntry: Identifiable {
    let id: String
    let group: Int
    let title: String
    let icon: String
    var hint: String?
    /// Why it can't be used now (shown greyed, not hidden).
    var disabled: String?
    var checked = false
    let run: () -> Void
}

/// The Task menu's items, grouped with separators. `heading`: the phone's page ⋯ menu puts "Tasks" above them.
struct TaskMenuList: View {
    let palette: Palette
    let pageId: String?
    var heading = false
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    @Environment(\.phoneLayout) private var phone
    /// Read once, when the menu opens (the menu may take the focus).
    @State private var current: String? = EditorFocus.shared.box?.currentTaskId()

    var body: some View {
        let p = palette
        let items = entries()
        if heading { MenuLabel(palette: p, text: "Tasks") }
        ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
            if i > 0, items[i - 1].group != item.group { MenuSeparator(palette: p) }
            MenuItem(palette: p, title: item.title, icon: item.icon, hint: phone ? nil : item.hint, disabled: item.disabled != nil,
                     checked: item.checked) {
                guard item.disabled == nil else { return }
                shell.menu = nil
                item.run()
            }
            .help(item.disabled ?? "")
            .accessibilityHint(item.disabled ?? "")
        }
    }

    private static let mod = "⌘"

    private func entries() -> [TaskMenuEntry] {
        let focus = EditorFocus.shared
        let nt = NoteTasks.shared
        // The BDD session is a preview whose pages are edited live (run 51788947488: Make task was greyed out in it).
        let canEdit = (Bdd.on || !session.preview) && (pageId.map { session.canEdit(page: $0) } ?? (session.workspace?.role != "viewer"))
        let task = current.flatMap { id in session.tasks.first { $0.id == id } }
        let taskEditable = task.map { session.canEdit(task: $0) && !$0.locked } ?? canEdit
        let picked = pageId.map { nt.picks(on: $0) } ?? []
        let selectMode = pageId.map { nt.sticky && nt.pickPage == $0 } ?? false
        let lines = TaskLineHub.pageTaskIds?() ?? []
        let targets: [String] = picked.isEmpty ? (current.map { [$0] } ?? []) : picked
        let none: String? = targets.isEmpty ? "Click in a task, or select tasks first" : nil
        let readOnly: String? = canEdit && taskEditable ? nil : "You can’t edit this page"
        let model: String? = nt.supported ? nil : "This server doesn’t have the task model yet"
        let noLine: String? = current == nil ? "Click in a task first" : nil
        let subtask = task?.parentId != nil
        let noTasks: String? = pageId == nil || lines.isEmpty ? "No tasks on this page" : nil
        let noPage: String? = pageId == nil ? "Open a page first" : nil
        let canPaste = TaskPasteboard.hasClip || !nt.cut.isEmpty
        let mod = Self.mod
        /// After a clipboard or move action on picked lines: they are let go (the sticky mode stays on).
        let done: () -> Void = { if !picked.isEmpty { nt.afterAction() } }

        var out: [TaskMenuEntry] = []
        out.append(TaskMenuEntry(id: "make", group: 1, title: "Make task", icon: "circle-check", hint: "\(mod)↩",
                                 disabled: !focus.active || !canEdit || focus.codeLanguage != nil ? "Click in a line of text first" : nil) {
            focus.run("convertToTask")
        })
        out.append(TaskMenuEntry(id: "new", group: 1, title: "New task", icon: "plus",
                                 disabled: !focus.active || !canEdit ? "Click in the page where the task should go" : nil) {
            focus.run("insertTask", ["title": ""])
        })
        out.append(TaskMenuEntry(id: "checkbox", group: 1, title: "Plain checkbox", icon: "square-check",
                                 disabled: !focus.active || !canEdit ? "Click in the page first" : nil) {
            focus.run("toggleChecklist")
        })
        out.append(TaskMenuEntry(id: "select", group: 2, title: selectMode ? "Done selecting" : "Select tasks", icon: "square-check-big",
                                 hint: selectMode ? "Esc" : nil, disabled: selectMode ? nil : noTasks) {
            guard let pageId else { return }
            if selectMode { nt.clearPicks() } else { nt.startSelectMode(page: pageId) }
        })
        out.append(TaskMenuEntry(id: "selectAll", group: 2, title: "Select all tasks on page", icon: "check-check", hint: "⇧\(mod)A",
                                 disabled: noTasks) {
            if let pageId { nt.selectAll(TaskLineHub.pageTaskIds?() ?? lines, page: pageId) }
        })
        out.append(TaskMenuEntry(id: "subtask", group: 3, title: "Add subtask", icon: "list-tree",
                                 disabled: readOnly ?? noLine ?? (subtask ? "A subtask can’t have subtasks" : nil)) {
            guard let id = current else { return }
            if BoxTextRenderer.collapsedTasks.contains(id) { BoxTextRenderer.toggleCollapsed(id) }
            TaskLineHub.edit?(id) { s in _ = s.addSubtask(parentTaskId: id) }
        })
        out.append(TaskMenuEntry(id: "checklist", group: 3, title: subtask ? "Make checklist item" : "Add checklist",
                                 icon: subtask ? "list-checks" : "list-plus", disabled: readOnly ?? noLine) {
            guard let id = current else { return }
            if subtask {
                let checked = task.map { session.isDone($0) } ?? false
                TaskLineHub.edit?(id) { s in _ = s.taskToChecklistItem(taskId: id, checked: checked) }
            } else {
                if BoxTextRenderer.collapsedTasks.contains(id) { BoxTextRenderer.toggleCollapsed(id) }
                TaskLineHub.edit?(id) { s in _ = try? s.command(name: "addChecklist", argsJson: "{\"id\":\"\(id)\"}") }
            }
        })
        out.append(TaskMenuEntry(id: "cut", group: 4, title: "Cut", icon: "scissors", hint: "\(mod)X", disabled: model ?? readOnly ?? none) {
            session.clipTasks(.cut, targets, fromPage: pageId)
            done()
        })
        out.append(TaskMenuEntry(id: "copy", group: 4, title: "Copy", icon: "copy", hint: "\(mod)C", disabled: model ?? none) {
            session.clipTasks(.copy, targets, fromPage: pageId)
            done()
        })
        out.append(TaskMenuEntry(id: "paste", group: 4, title: "Paste task", icon: "clipboard-paste", hint: "\(mod)V",
                                 disabled: model ?? readOnly ?? (!canPaste ? "Cut or copy a task first"
                                     : task == nil && !focus.active ? "Click in the page where it should go" : nil)) {
            paste(task)
        })
        out.append(TaskMenuEntry(id: "link", group: 4, title: picked.count > 1 ? "Copy links" : "Copy link", icon: "link-2", disabled: model ?? none) {
            if session.clipTasks(.link, targets, fromPage: pageId) != nil {
                shell.say(targets.count > 1 ? "Links copied: paste them into a note" : "Link copied: paste it into a note")
            }
            done()
        })
        out.append(TaskMenuEntry(id: "free", group: 5, title: "Break free from page", icon: "link-2-off", disabled: model ?? readOnly ?? none) {
            session.detachTasks(targets, shell: shell)
            done()
        })
        out.append(TaskMenuEntry(id: "move", group: 5, title: "Move to page…", icon: "folder-input", disabled: model ?? readOnly ?? none) {
            nt.moving = targets
            done()
        })
        let hidden = pageId.map { HideDoneTasks.shared.isOn($0) } ?? false
        out.append(TaskMenuEntry(id: "completed", group: 6, title: "Show completed tasks", icon: "eye", disabled: noPage, checked: !hidden) {
            if let pageId { HideDoneTasks.shared.set(pageId, hide: !hidden) }
        })
        out.append(TaskMenuEntry(id: "open", group: 7, title: "Open in Tasks", icon: "list-todo", disabled: noPage) {
            guard let pageId else { return }
            // All tasks opened clean, then filtered to the page (Reset takes the filter off).
            shell.views.opening = shell.route != .tasks(.all)
            shell.openTaskView(.all, session)
            shell.tv.pages = [pageId]
            shell.route = .tasks(.all)
        })
        return out
    }

    /// "Paste task": after the current task's line (as a sibling: a subtask's goes under the same parent), else at the caret
    /// (the box's own Cmd+V path, which also brings a copied range's text and pastes link chips).
    private func paste(_ task: CoreTask?) {
        if let task, let clip = TaskPasteboard.read(), clip.op != .link {
            let sub = task.parentId != nil
            let place = TaskPlace(pageId: sub ? nil : (task.pageId ?? pageId), boxId: sub ? nil : task.boxId, afterTaskId: task.id,
                                  parentTaskId: task.parentId)
            session.pasteTasks(clip, to: place, shell: shell)
            return
        }
        if EditorFocus.shared.box?.pasteTaskClipboard() != true { shell.say("Nothing to paste: cut or copy a task first") }
    }
}

/// The ribbon's Task menu card (and the phone's sheet of it).
struct TaskMenuCard: View {
    let palette: Palette
    let pageId: String?
    @Environment(\.phoneLayout) private var phone

    var body: some View {
        MenuCard(palette: palette, width: phone ? 320 : 288, radius: 10, padding: 4) {
            TaskMenuList(palette: palette, pageId: pageId)
        }
    }
}
