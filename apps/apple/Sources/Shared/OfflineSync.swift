// Local-first sync (M7): the core keeps the workspace's tree, tasks and opened pages on the device, queues what is changed
// offline and sends it when the server can be reached (docs/rewrite/status/notes/m7-uniffi.md). The app:
//   - syncs (`Core.syncWorkspace`) at launch and on reconnect (`SessionModel.reload`), when it comes to the front, every 45 s
//     while in front and on pull-to-refresh, off the main thread, and draws the tree and tasks from the store afterwards;
//   - shows the offline pill with what is waiting (`pendingChanges().total`) and "Offline" in the page bar;
//   - follows ids made offline that the server replaced (`SyncListener.onIdsRemapped`): the open page, the sidebar, recents
//     and favourites;
//   - closes an open page the sync found locked or removed, and switches workspace when one is gone;
//   - sends the queued edits of pages that aren't open (`flushPageEdits`) in the background.
import Foundation
import NotiveloCore
import SwiftUI

extension SessionModel {
    /// Offline as far as the app knows: no network path, or the core could not reach the server.
    var isOffline: Bool { !online || coreOffline }

    /// Hear the core's id remaps and offline changes (after every sign-in, the core being new).
    func listenToSync() {
        let hub = SyncHub(self)
        _ = local { $0.setSyncListener(listener: hub) }
    }

    /// Send what is queued and pull the workspace's changes; afterwards the screens draw from the store. One at a time: asked
    /// while one runs, it runs once more after it. A full reload already syncs, so this waits for it.
    func syncNow() {
        guard !preview, phase == .signedIn, let ws = workspaceId else { return }
        if syncing || loading {
            syncAgain = syncing
            return
        }
        syncing = true
        let unlocked = locksOpen
        call(localFirst: true, { core -> (SyncSummary, Tree?, [CoreTask]?, PendingChanges) in
            let s = try core.syncWorkspace(workspaceId: ws)
            let tree = s.treeChanged || !s.remapped.isEmpty ? core.cachedTree(workspaceId: ws) : nil
            // Unlocked locked pages: the store has their tasks redacted, so the task list comes from the server instead.
            let tasks = s.tasksChanged && !unlocked ? core.cachedTasks(workspaceId: ws) : nil
            return (s, tree, tasks, core.pendingChanges())
        }) { result in
            self.syncing = false
            switch result {
            case let .success((summary, tree, tasks, pending)):
                self.pendingCount = Int(pending.total)
                self.showStored(tree: tree, tasks: tasks, workspace: ws)
                if summary.tasksChanged && unlocked { self.refreshTasks() }
                self.synced(summary, workspace: ws)
                if !summary.offline { self.prefetchPages(ws) }
            case .failure:
                // Signed out ends the session in `call`; a store failure is in `Core.syncError()` and the next sync tries again.
                break
            }
            if self.syncAgain {
                self.syncAgain = false
                self.syncNow()
            }
        }
    }

    /// After unlocking or relocking the locked pages: the task list changes without a feed entry, so a full refetch.
    func resyncNow() {
        guard !preview, phase == .signedIn, let ws = workspaceId else { return }
        call(localFirst: true, { core -> (SyncSummary, Tree?, PendingChanges) in
            let s = try core.resyncWorkspace(workspaceId: ws)
            return (s, core.cachedTree(workspaceId: ws), core.pendingChanges())
        }) { result in
            guard case let .success((summary, tree, pending)) = result else {
                self.refreshTasks()
                return
            }
            self.pendingCount = Int(pending.total)
            self.showStored(tree: tree, tasks: nil, workspace: ws)
            self.refreshTasks()
            self.synced(summary, workspace: ws)
        }
    }

    /// What a sync found, besides the lists: ids, gone pages and workspaces, refusals, pages whose edits wait.
    func synced(_ s: SyncSummary, workspace ws: String) {
        coreOffline = s.offline
        if !s.remapped.isEmpty { idsRemapped(s.remapped) }
        if s.forgotten {
            ShellBridge.shared.shell?.say("This workspace is no longer available.")
            forgetWorkspace(ws)
            return
        }
        if !s.lockedPages.isEmpty || !s.removedPages.isEmpty {
            ShellBridge.shared.shell?.pagesGone(locked: s.lockedPages, removed: s.removedPages, self)
        }
        if let first = s.refused.first {
            // "kind id: reason": the reason is the server's.
            let reason = first.split(separator: ":", maxSplits: 1).dropFirst().first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
            let more = s.refused.count > 1 ? " (and \(s.refused.count - 1) more)" : ""
            ShellBridge.shared.shell?.say("A change made offline couldn’t be saved" + (reason.isEmpty ? "" : ": \(reason)") + more)
        }
        if !s.offline { flushPages(s.queuedPages) }
    }

    /// Send the queued edits of pages that are not open (open pages send their own), one at a time in the background.
    func flushPages(_ pages: [String]) {
        guard let core = local({ $0 }) else { return }
        let open = ShellBridge.shared.shell?.openLive?.pageId
        for id in pages where id != open && !flushing.contains(id) {
            flushing.insert(id)
            flushQueue.async { [weak self] in
                _ = try? core.flushPageEdits(pageId: id, timeoutMs: 15000)
                DispatchQueue.main.async {
                    self?.flushing.remove(id)
                    self?.refreshPending()
                }
            }
        }
    }

    /// The waiting count again (after a write that may have queued something).
    func refreshPending() {
        guard !preview, phase == .signedIn else { return }
        call(localFirst: true, { $0.pendingChanges() }) { result in
            if case let .success(p) = result { self.pendingCount = Int(p.total) }
        }
    }

    /// Ids made offline that the server has replaced (from the listener and in the summary; the same pairs twice do no harm).
    func idsRemapped(_ remaps: [IdRemap]) {
        guard !remaps.isEmpty else { return }
        var ids: [String: String] = [:]
        for r in remaps { ids[r.localId] = r.serverId }
        guard let ws = workspaceId else {
            ShellBridge.shared.shell?.remap(ids)
            return
        }
        // The stored tree first (it has the new ids), then the screens follow: a page reopened under its new id finds its row.
        call(localFirst: true, { $0.cachedTree(workspaceId: ws) }) { result in
            if case let .success(tree?) = result { self.showStored(tree: tree, tasks: nil, workspace: ws) }
            ShellBridge.shared.shell?.remap(ids)
        }
    }

    /// Whether a page was made offline and the server doesn't have it yet (it can't be opened live until it has).
    func isLocalNode(_ id: String) -> Bool {
        local { $0.isLocalNode(nodeId: id) } ?? false
    }
}

/// The core's `SyncListener`: called on the core's thread, so it only hops to the main thread.
final class SyncHub: SyncListener, @unchecked Sendable {
    private weak var session: SessionModel?

    init(_ session: SessionModel) { self.session = session }

    func onIdsRemapped(remaps: [IdRemap]) {
        DispatchQueue.main.async { [weak self] in self?.session?.idsRemapped(remaps) }
    }

    func onOfflineChanged(offline: Bool) {
        DispatchQueue.main.async { [weak self] in
            guard let session = self?.session else { return }
            session.coreOffline = offline
            session.refreshPending()
            // Back online: send and pull at once rather than at the next tick.
            // (A sync that found the server says so itself: no second one then.)
            if !offline, !session.syncing, !session.loading { session.syncNow() }
        }
    }
}

extension Shell {
    /// Ids made offline were replaced by the server's: the open page or section, the notebook, the sidebar, recents, favourites.
    func remap(_ ids: [String: String]) {
        func m(_ id: String) -> String { ids[id] ?? id }
        switch route {
        case let .page(id) where ids[id] != nil: route = .page(m(id))
        case let .section(id) where ids[id] != nil: route = .section(m(id))
        default: break
        }
        if let nb = notebookId, ids[nb] != nil { notebookId = m(nb) }
        if let nb = phoneNotebook, ids[nb] != nil { phoneNotebook = m(nb) }
        if expanded.contains(where: { ids[$0] != nil }) { expanded = Set(expanded.map(m)) }
        let preview = UserDefaults.standard.bool(forKey: "previewSignedIn")
        if recents.contains(where: { ids[$0] != nil }) {
            recents = recents.map(m)
            if !preview { UserDefaults.standard.set(recents, forKey: "recentPages") }
        }
        if favourites.values.contains(where: { list in list.contains { ids[$0] != nil } }) {
            favourites = favourites.mapValues { list in list.map(m) }
            if !preview { UserDefaults.standard.set(favourites, forKey: "favouritePages") }
        }
    }

    /// The sync dropped pages: locked elsewhere (their stored copy is gone) or removed. An open one closes.
    func pagesGone(locked: [String], removed: [String], _ session: SessionModel) {
        guard case let .page(id) = route else { return }
        if removed.contains(id) {
            route = .notes
            say("This page was deleted or you no longer have access to it.")
        } else if locked.contains(id), !session.locksOpen {
            route = .notes
            say("This page was locked.")
        }
    }
}

/// Syncs when the app comes to the front and every 45 s while it is in front (there is no push nudge from the server yet).
/// Launch, reconnect and pull-to-refresh sync through `SessionModel.reload`.
struct OfflineSyncDriver: ViewModifier {
    let session: SessionModel
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onReceive(Timer.publish(every: 45, on: .main, in: .common).autoconnect()) { _ in
                if scenePhase == .active { session.syncNow() }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { session.syncNow() }
            }
    }
}
