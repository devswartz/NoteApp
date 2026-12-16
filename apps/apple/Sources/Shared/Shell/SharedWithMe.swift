import NotiveloCore
import SwiftUI

/// "Shared with me" (the web's `SharedWithMe`): pages other people shared with this person one by one, from any workspace.
/// Core: `sharedPages()` (loaded with the tree), `removePageShare` for the x.
///
/// A page shared with me, in the notebook dropdown (the web's `SharedWithMe` there): its icon and title, the workspace when it
/// is another one, and × to remove it from the list.
struct SharedPageMenuRow: View {
    let entry: SharedPageEntry
    let palette: Palette
    @Environment(\.phoneLayout) private var phone
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let p = palette
        let e = entry
        let active = shell.route == .page(e.id)
        HStack(spacing: 10) {
            Button {
                shell.menu = nil
                shell.open(page: e.id)
            } label: {
                HStack(spacing: 10) {
                    Group {
                        if let icon = e.icon, !icon.isEmpty { Text(icon).font(.system(size: 13)) } else { Icon("file-text", 15, p.textMuted.color) }
                    }
                    .frame(width: 18)
                    Text(e.title.isEmpty ? "Untitled" : e.title)
                        .font(.web(phone ? 15 : 14, active ? 500 : 400))
                        .foregroundStyle(active ? p.accent.color : p.text.color)
                        .lineLimit(1)
                    if e.workspaceId != session.workspaceId {
                        Text(e.workspaceName).font(.web(11.5)).foregroundStyle(p.textMuted.color).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.leading, 10).frame(height: phone ? 44 : 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
            Button { shell.leaveShare(e.id, session) } label: {
                Icon("x", 13, p.textMuted.color).frame(width: phone ? 36 : 22, height: phone ? 36 : 22)
            }
            .buttonStyle(.plain)
            .help("Remove from Shared with me")
            .accessibilityLabel("Remove from Shared with me")
            .padding(.trailing, 6)
        }
    }
}
