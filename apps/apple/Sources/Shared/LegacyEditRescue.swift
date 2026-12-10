// The one-time rescue of the old app's unsynced page edits (final-release-plan §6.1 R2, §6.2; notes/offline-rescue.md).
//
// After the first sync that reaches the server in a session (so the stored trees say which pages are this account's), every
// `noteapp-page-<id>` database the old Capacitor/Tauri app left (`LegacyIDB`) is read and its Yjs updates go to the core
// (`Core.applyRescuedUpdates`), which queues them like an offline edit; the queued pages are then sent (`flushPages`). Yjs
// merges, so what the server already has changes nothing. A database is deleted only after the core has decided it: stored in
// its outbox, already in the page, or skipped (gone, no access, locked, not Yjs). Pages it can't decide yet (offline, not in a
// stored tree yet) stay for the next launch. Only counts are logged, never content or ids.
import Foundation
import NotiveloCore
import os

/// What one run did, counted per outcome (nothing else is kept or logged).
struct RescueTally: Equatable {
    var queued = 0, alreadySynced = 0, gone = 0, locked = 0, invalid = 0, later = 0, unreadable = 0

    mutating func add(_ o: RescueOutcome) {
        switch o {
        case .queued: queued += 1
        case .alreadySynced: alreadySynced += 1
        case .gone: gone += 1
        case .locked: locked += 1
        case .invalid: invalid += 1
        case .retryLater: later += 1
        }
    }

    /// Whether the old copy can go: everything but "try later" (the core has stored it, or it is skipped for good).
    static func settled(_ o: RescueOutcome) -> Bool { o != .retryLater }

    /// Nothing is left for another run.
    var finished: Bool { later == 0 && unreadable == 0 }

    var line: String {
        "rescue: queued \(queued), already synced \(alreadySynced), gone \(gone), locked \(locked), invalid \(invalid), "
            + "later \(later), unreadable \(unreadable)"
    }
}

enum LegacyRescueState {
    static let doneKey = "legacyEditRescueDone"
    static let runsKey = "legacyEditRescueRuns"
    /// Launches that try again while some pages can't be decided (offline, not synced yet); after that the old copies stay.
    static let maxRuns = 20

    static var due: Bool {
        let d = UserDefaults.standard
        return !d.bool(forKey: doneKey) && d.integer(forKey: runsKey) < maxRuns
    }
}

extension SessionModel {
    private static let rescueLog = Logger(subsystem: "com.devswartz.notivelo", category: "rescue")

    /// Once per launch, after a sync that reached the server, until every old database is settled.
    func rescueLegacyEdits() {
        guard !preview, phase == .signedIn, !rescueTried, LegacyRescueState.due else { return }
        rescueTried = true
        _Concurrency.Task { @MainActor in await self.runLegacyRescue() }
    }

    @MainActor
    private func runLegacyRescue() async {
        let idb = LegacyIDB()
        defer { idb.close() }
        guard await idb.open() else {
            Self.rescueLog.notice("rescue: the old storage could not be opened")
            UserDefaults.standard.set(UserDefaults.standard.integer(forKey: LegacyRescueState.runsKey) + 1, forKey: LegacyRescueState.runsKey)
            return
        }
        let names = await idb.pageDatabases()
        var tally = RescueTally()
        var queued: [String] = []
        for name in names {
            guard phase == .signedIn, let pageId = LegacyIDB.pageId(database: name) else { continue }
            guard let updates = await idb.updates(name) else {
                tally.unreadable += 1
                continue
            }
            let outcome: RescueOutcome = await withCheckedContinuation { c in
                call(localFirst: true, { try $0.applyRescuedUpdates(pageId: pageId, updates: updates) }) { result in
                    if case let .success(o) = result { c.resume(returning: o) } else { c.resume(returning: .retryLater) }
                }
            }
            tally.add(outcome)
            if outcome == .queued { queued.append(pageId) }
            // Only once the core has it (or never wants it): the outbox is in the store's SQLite file by now.
            if RescueTally.settled(outcome), !(await idb.delete(name)) { tally.unreadable += 1 }
        }
        let d = UserDefaults.standard
        if tally.finished, phase == .signedIn { d.set(true, forKey: LegacyRescueState.doneKey) }
        d.set(d.integer(forKey: LegacyRescueState.runsKey) + 1, forKey: LegacyRescueState.runsKey)
        if !names.isEmpty { Self.rescueLog.notice("\(names.count) old page databases; \(tally.line, privacy: .public)") }
        if !queued.isEmpty {
            flushPages(queued)
            refreshPending()
        }
    }
}
