import NotiveloCore
import SwiftUI

/// The workspace filter chips of the task lists and the search (docs/design/screens/task-filter.png, search-filter.png):
/// "All workspaces", then one chip per workspace. None picked = all. Picking every workspace goes back to All.
struct WorkspaceChips: View {
    @Binding var selected: Set<String>
    let workspaces: [Workspace]
    /// The iPhone with more than three workspaces: one "Workspaces" menu button instead of the chips (§5).
    var menu = false
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    var body: some View {
        if menu {
            menuButton
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    chip(L10n.tasksWorkspacesAll, on: selected.isEmpty) { selected = [] }
                    ForEach(workspaces, id: \.id) { ws in
                        chip(ws.name, on: selected.contains(ws.id), workspace: ws.id) { toggle(ws.id) }
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(L10n.tasksWorkspacesLabel)
        }
    }

    /// "All workspaces", the one picked, or "3 workspaces".
    private var summary: String {
        let picked = workspaces.filter { selected.contains($0.id) }
        if picked.isEmpty { return L10n.tasksWorkspacesAll }
        return picked.count == 1 ? picked[0].name : L10n.tasksWorkspacesSome(count: picked.count)
    }

    private var menuButton: some View {
        let p = theme.chrome
        let on = !selected.isEmpty
        return Menu {
            SwiftUI.Section(L10n.tasksWorkspacesLabel) {
                Button { selected = [] } label: {
                    if selected.isEmpty { Label(L10n.tasksWorkspacesAll, systemImage: "checkmark") } else { Text(L10n.tasksWorkspacesAll) }
                }
                ForEach(workspaces, id: \.id) { ws in
                    Button { toggle(ws.id) } label: {
                        if selected.contains(ws.id) { Label(ws.name, systemImage: "checkmark") } else { Text(ws.name) }
                    }
                }
            }
        } label: {
            HStack(spacing: 6) {
                Icon("building-complex", 14, (on ? p.accent : p.text2).color)
                Text(summary).font(.web(14, 500)).foregroundStyle((on ? p.accent : p.text).color).lineLimit(1)
                Icon("chevron-down", 12, p.text2.color)
            }
            .padding(.horizontal, 12).frame(height: 34)
            .background((on ? p.accentSoft : p.bgSubtle).color, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke((on ? p.accentSoft : p.border).color, lineWidth: 1))
        }
        .plainMenu()
        .fixedSize()
        .accessibilityLabel(L10n.appleTasksWorkspacesMenu)
    }

    private func toggle(_ id: String) {
        var next = selected
        if next.contains(id) { next.remove(id) } else { next.insert(id) }
        selected = next.count == workspaces.count ? [] : next
    }

    private func chip(_ title: String, on: Bool, workspace: String? = nil, _ action: @escaping () -> Void) -> some View {
        let p = theme.chrome
        return Button(action: action) {
            HStack(spacing: 4) {
                if on { Icon("check", 12, p.accent.color) } else if let workspace { WorkspaceIcon(workspace, 16, p) }
                Text(title).font(.web(phone ? 14 : 12.5, 500)).foregroundStyle((on ? p.accent : p.text).color).lineLimit(1)
            }
            .padding(.horizontal, 10)
            .frame(height: phone ? 34 : 26)
            .background((on ? p.accentSoft : p.bgSubtle).color, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke((on ? p.accentSoft : p.border).color, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The small workspace label on a task row when tasks of several workspaces show.
struct WorkspaceTag: View {
    let name: String
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        Text(name).font(.web(11, 500)).foregroundStyle(p.textMuted.color).lineLimit(1)
            .padding(.horizontal, 5).frame(height: 18)
            .background(p.bgSubtle.color, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).stroke(p.border.color, lineWidth: 1))
    }
}
