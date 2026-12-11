import NotiveloCore
import SwiftUI

// Task rows act in place (Devon's request, 2026-12-09; the web's TaskRow with its DueChip, PriorityChip, AssigneeChip and
// TagMenu): the tick completes, the due date, priority flag, tags and avatar open their menus at the chip (the same pickers
// the task panel uses, `TaskPickers.swift`, in the shell's menu layer; a bottom sheet on a phone), the title edits in place,
// the page chip goes to the page. Only the "open details" button at its right end (on hover; always on a phone) opens the
// task's panel or sheet (Devon's task-row spec, 2026-12-10). Empty fields show a faint chip while the pointer is over the row.

extension Shell {
    /// Where a row chip's menu opens from (its frame is taken when it is pressed).
    static func rowAnchor(_ id: String, _ pick: TaskPick) -> String { "task-row-\(pick):\(id)" }

    /// Open a row chip's picker. The task's workspace gives the picker its people and tags.
    func openRowPick(_ task: CoreTask, _ pick: TaskPick, _ session: SessionModel) {
        if !task.workspaceId.isEmpty { session.ensureLookups(task.workspaceId) }
        if pick == .assignee && !session.preview { session.loadDetail(task.id) }
        searchOpen = false
        menu = .taskRow(task.id, pick)
    }
}

/// A chip on a task row that opens its menu: remembers where it is when pressed (the menu opens there); accent on hover.
struct RowChip<Content: View>: View {
    let anchor: String
    let label: String
    let action: () -> Void
    @ViewBuilder let content: (Bool) -> Content
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var hover = false

    var body: some View {
        content(hover)
            .frame(minHeight: 18)
            .overlay {
                GeometryReader { g in
                    Color.clear
                        .contentShape(Rectangle().inset(by: -5))
                        .onTapGesture {
                            shell.frames[anchor] = g.frame(in: .named("shell"))
                            action()
                        }
                        .onAppear { if session.preview { shell.frames[anchor] = g.frame(in: .named("shell")) } }
                }
            }
            .onHover { hover = $0 }
            .help(label)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { action() }
    }
}

/// Corpus mode (look shots): a read-only chip still says where it is, so a look state can open its menu there.
struct PreviewAnchor: ViewModifier {
    let id: String
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    func body(content: Content) -> some View {
        content.background {
            if session.preview {
                GeometryReader { g in Color.clear.onAppear { shell.frames[id] = g.frame(in: .named("shell")) } }
            }
        }
    }
}

/// "Open details" at a row's right end (SF Symbol sidebar.right): on hover on a Mac or an iPad pointer, always on a phone.
struct TaskRowOpenButton: View {
    let task: CoreTask
    let shown: Bool
    let palette: Palette
    @Environment(\.phoneLayout) private var phone
    @Environment(Shell.self) private var shell
    static let title = "Open details"

    var body: some View {
        let on = shown && !task.locked
        Button { shell.openTask(task.id) } label: {
            Image(systemName: "sidebar.right")
                .font(.system(size: phone ? 15 : 13))
                .foregroundStyle(palette.textMuted.color)
                .frame(width: phone ? 32 : 22, height: phone ? 28 : 20)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle(radius: 5, pressed: palette.bgPressed.color))
        .opacity(on ? 1 : 0)
        .allowsHitTesting(on)
        .help(Self.title)
        .accessibilityLabel(Self.title)
        .accessibilityHidden(!on)
    }
}

/// A tag on a task row (the web's `.task-meta .tag-chip`): its name, tinted with its colour, on a 16 % wash.
struct TaskTagChip: View {
    let tag: TaskTag

    var body: some View {
        let c = PlatformColor(css: tag.color)
        Text(tag.name)
            .font(.web(12, 500))
            .foregroundStyle(c.color)
            .lineLimit(1)
            .frame(maxWidth: 128)
            .padding(.horizontal, 6)
            .frame(height: 18)
            .background(c.withAlphaComponent(0.16).color, in: Capsule())
    }
}

/// A row chip's menu: the panel's pickers (due date with its calendar, priority, assignee, tags) on the live task. Picking
/// a date, priority or person closes it; tags stay open for several picks.
struct TaskRowPickCard: View {
    let taskId: String
    let pick: TaskPick
    let width: CGFloat
    let maxHeight: CGFloat
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        if let task = session.shownTasks.first(where: { $0.id == taskId }) {
            PickCard(palette: p, width: width, maxHeight: maxHeight) { picker(task, p) }
        }
    }

    private func change(_ task: CoreTask, _ c: TaskChanges) {
        guard !session.preview else { return }
        session.update(task.id, c) { shell.say($0) }
    }

    private func close() { shell.menu = nil }

    @ViewBuilder
    private func picker(_ task: CoreTask, _ p: Palette) -> some View {
        switch pick {
        case .due:
            DuePick(palette: p, value: task.dueDate, width: width) { day in
                change(task, TaskChanges(dueDate: day, clearDueDate: day == nil))
                close()
            }
        case .priority:
            PriorityPick(palette: p, value: task.priority) { n in
                change(task, TaskChanges(priority: n))
                close()
            }
        case .assignee:
            AssigneePick(palette: p, value: task.assigneeId, teamId: session.details[task.id]?.teamId, workspace: task.workspaceId.isEmpty ? nil : task.workspaceId) { id in
                change(task, TaskChanges(assigneeId: id, clearAssignee: id == nil))
                close()
            }
        case .tags:
            TagsPick(palette: p, value: task.tagIds, workspace: task.workspaceId.isEmpty ? nil : task.workspaceId) { ids in change(task, TaskChanges(tagIds: ids)) }
        default:
            EmptyView()
        }
    }
}

extension MenuLayer {
    /// Where a row chip's menu goes: under the chip (above it when there is no room below), the assignee's end-aligned; a
    /// bottom sheet on a phone.
    func rowPickPlacement(_ id: String, _ pick: TaskPick, phone: Bool, frame f: CGRect) -> (point: CGPoint, alignment: Alignment, width: CGFloat, maxHeight: CGFloat) {
        let w: CGFloat = phone ? width - 16 : (pick == .due ? 320 : 260)
        let want: CGFloat = pick == .due ? 470 : 300
        let below = f.maxY + 4 + want <= height - 8 || f.minY < height / 2
        let trailing = pick == .assignee
        let x = trailing ? max(f.maxX, w + 8) : min(f.minX, width - w - 8)
        let y = below ? f.maxY + 4 : f.minY - 4
        let alignment: Alignment = below ? (trailing ? .topTrailing : .topLeading) : (trailing ? .bottomTrailing : .bottomLeading)
        let maxHeight = max(160, below ? height - y - 12 : y - 12)
        return (CGPoint(x: x, y: y), alignment, w, maxHeight)
    }
}
