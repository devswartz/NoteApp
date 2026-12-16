import Foundation
import SwiftUI

/// Which sections are open in the sidebar tree, and which workspace groups are folded in the notebook picker, kept on this
/// device per person and workspace (the web keeps its tree's open/closed nodes in `noteapp.sidebar`, too). Switching to
/// another workspace's notebook and back, or quitting and reopening the app, shows the tree as it was left.
///
/// Stored as `"<user>|<workspace>"` → section ids (like the favourites). A section whose workspace is not known yet (the
/// tree still loading, or made offline) stays in the bucket it was in.
enum TreeExpansion {
    static let sectionsKey = "expandedSections"
    static let workspacesKey = "collapsedWorkspaces"

    private static var preview: Bool { UserDefaults.standard.bool(forKey: "previewSignedIn") }

    /// Every open section this person left, across their workspaces.
    static func sections(user: String) -> Set<String> {
        let all = (UserDefaults.standard.dictionary(forKey: sectionsKey) as? [String: [String]]) ?? [:]
        return Set(all.filter { $0.key.hasPrefix(user + "|") }.values.flatMap { $0 })
    }

    /// Save the open sections, each under its workspace.
    static func save(_ expanded: Set<String>, user: String, workspaceOf: (String) -> String?) {
        guard !preview else { return }
        let defaults = UserDefaults.standard
        var all = (defaults.dictionary(forKey: sectionsKey) as? [String: [String]]) ?? [:]
        let prefix = user + "|"
        // Where each section was saved before (for one whose workspace is not known now).
        var before: [String: String] = [:]
        for (key, ids) in all where key.hasPrefix(prefix) {
            for id in ids { before[id] = key }
        }
        var buckets: [String: [String]] = [:]
        for id in expanded.sorted() {
            if let ws = workspaceOf(id) {
                buckets[prefix + ws, default: []].append(id)
            } else if let key = before[id] {
                buckets[key, default: []].append(id)
            } else {
                buckets[prefix, default: []].append(id)
            }
        }
        all = all.filter { !$0.key.hasPrefix(prefix) }
        for (key, ids) in buckets { all[key] = ids }
        defaults.set(all, forKey: sectionsKey)
    }

    static func collapsedWorkspaces(user: String) -> Set<String> {
        let all = (UserDefaults.standard.dictionary(forKey: workspacesKey) as? [String: [String]]) ?? [:]
        return Set(all[user] ?? [])
    }

    static func saveCollapsedWorkspaces(_ ids: Set<String>, user: String) {
        guard !preview else { return }
        let defaults = UserDefaults.standard
        var all = (defaults.dictionary(forKey: workspacesKey) as? [String: [String]]) ?? [:]
        all[user] = ids.sorted()
        defaults.set(all, forKey: workspacesKey)
    }
}

/// Puts the person's tree back when they are known (sign-in, launch) and saves it whenever a section opens or closes.
struct TreeExpansionMemory: ViewModifier {
    let shell: Shell
    let session: SessionModel

    func body(content: Content) -> some View {
        content
            .onChange(of: session.user?.id, initial: true) { _, user in
                guard let user, !session.preview else { return }
                shell.expansionUser = nil
                shell.expanded.formUnion(TreeExpansion.sections(user: user))
                shell.collapsedWorkspaces = TreeExpansion.collapsedWorkspaces(user: user)
                shell.expansionUser = user
            }
            .onChange(of: shell.expanded) { _, expanded in
                guard let user = shell.expansionUser, user == session.user?.id else { return }
                TreeExpansion.save(expanded, user: user) { session.workspaceOf(section: $0) }
            }
            .onChange(of: shell.collapsedWorkspaces) { _, ids in
                guard let user = shell.expansionUser, user == session.user?.id else { return }
                TreeExpansion.saveCollapsedWorkspaces(ids, user: user)
            }
    }
}
