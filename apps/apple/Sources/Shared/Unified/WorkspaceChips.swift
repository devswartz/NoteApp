import NotiveloCore
import SwiftUI

/// The workspace filter chips of the task lists and the search (docs/design/screens/task-filter.png, search-filter.png):
/// "All workspaces", then one chip per workspace. None picked = all. Picking every workspace goes back to All.
struct WorkspaceChips: View {
    @Binding var selected: Set<String>
    let workspaces: [Workspace]
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                chip("All workspaces", on: selected.isEmpty) { selected = [] }
                ForEach(workspaces, id: \.id) { ws in
                    chip(ws.name, on: selected.contains(ws.id)) { toggle(ws.id) }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Workspaces")
    }

    private func toggle(_ id: String) {
        var next = selected
        if next.contains(id) { next.remove(id) } else { next.insert(id) }
        selected = next.count == workspaces.count ? [] : next
    }

    private func chip(_ title: String, on: Bool, _ action: @escaping () -> Void) -> some View {
        let p = theme.chrome
        return Button(action: action) {
            HStack(spacing: 4) {
                if on { Icon("check", 12, p.accent.color) }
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
