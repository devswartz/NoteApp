import NotiveloCore
import SwiftUI

// Settings > Workspaces > Tags: the parts shared by the list (WorkspaceSettings.swift) and the dialogs (WorkspaceDialogs.swift).
// Rules live in the Rust core (`tagEditorNameProblem`, `tagUsage`); behaviour is the web's (docs/design/tag-editor.md).

extension SessionModel {
    /// Anyone who can edit adds tags (owners, admins, members); viewers only look.
    var canAddTags: Bool { preview || (workspace?.role).map { $0 != "viewer" } ?? false }
}

enum TagUsageText {
    /// "No tasks", "1 task", "N tasks".
    static func text(_ n: UInt32) -> String {
        n == 0 ? L10n.tagEditorUsedNone : n == 1 ? L10n.tagEditorUsedOne : L10n.tagEditorUsedMany(n: n)
    }

    /// What the delete confirm says: how many tasks lose the tag.
    static func deleteMessage(_ n: Int) -> String {
        n == 0 ? L10n.tagEditorDeleteNone : n == 1 ? L10n.tagEditorDeleteOne : L10n.tagEditorDeleteMany(n: n)
    }

    /// The red line under the name field, or nil when the name can be saved (or is just empty).
    static func problemNote(_ raw: String, tags: [TaskTag], except: String?) -> String? {
        switch tagEditorNameProblem(raw: raw, tags: tags, exceptId: except) {
        case .duplicate: return L10n.tagEditorDuplicate(name: tagEditorCleanName(raw: raw))
        case .tooLong: return L10n.tagEditorTooLong
        default: return nil
        }
    }
}

/// The nine colours of a new tag, one selected.
struct TagSwatches: View {
    @Binding var color: String
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        HStack(spacing: 8) {
            ForEach(workspaceColors, id: \.self) { c in
                Button { color = c } label: {
                    Circle().fill(PlatformColor(css: c).color).frame(width: 20, height: 20)
                        .overlay(Circle().stroke(p.text.color, lineWidth: c == color ? 2 : 0).padding(-3))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(colourName(c))
                .accessibilityAddTraits(c == color ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L10n.tagEditorColour)
    }
}
