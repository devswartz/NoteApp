import Foundation
import NotiveloCore

/// Catch up in corpus mode (`-lookState catchup`, `catchup-empty`, `catchup-follow`, `catchup-toast`, `catchup-settings`).
extension LookData {
    private static func counts(comments: UInt32 = 0, replies: UInt32 = 0, edits: UInt32 = 0, renames: UInt32 = 0,
                               added: UInt32 = 0, done: UInt32 = 0) -> CatchUpCounts {
        CatchUpCounts(comments: comments, replies: replies, resolved: 0, edits: edits, renames: renames, tasksAdded: added, tasksDone: done)
    }

    private static func row(_ id: String, _ title: String, _ who: String, _ minutes: Double, _ c: CatchUpCounts, _ summary: String,
                            _ snippet: String?) -> CatchUpPageRow {
        CatchUpPageRow(pageId: id, title: title, who: who, actorIds: [], latestAt: iso(minutesAgo: minutes), counts: c,
                       summary: summary, snippet: snippet, locked: false)
    }

    static var catchUpFeed: CatchUpFeed {
        let look = CatchUpGroup(notebookId: "look", title: LookCatchUpNames.lookReference, workspaceId: "demo-team", pages: [
            row(pageId("canvas-boxes"), "Canvas", "Ana Silva, Ben Okafor", 25, counts(comments: 3, replies: 1, edits: 2),
                "3 comments · 1 reply · edited", "Moved the table up, can you check the totals?"),
            row(pageId("tasks"), "Tasks", "Chen Wei", 2 * 60, counts(added: 1, done: 2), "1 task added · 2 tasks done",
                "Send the meeting notes to the team"),
        ])
        let roadmap = CatchUpGroup(notebookId: "nb-roadmap", title: LookCatchUpNames.roadmap, workspaceId: "demo-team", pages: [
            row("p-launch", "Launch plan", "Ana Silva", 5 * 60, counts(edits: 1, renames: 1), "edited · renamed", nil),
            row("p-budget", "Budget", "Ben Okafor, Chen Wei", 9 * 60, counts(comments: 1, edits: 3), "1 comment · edited",
                "Budget moved to Q2, pending sign-off"),
        ])
        let shared = CatchUpGroup(notebookId: nil, title: L10n.catchUpSharedWithMe, workspaceId: nil, pages: [
            row("p-weekly", "Weekly sync", "Ana Silva", 26 * 60, counts(replies: 1), "1 reply", "Agreed, let’s keep Thursdays"),
        ])
        return CatchUpFeed(supported: true, enabled: true, offline: false, generatedAt: iso(minutesAgo: 0), groups: [look, roadmap, shared],
                           totalPages: 7, nextCursor: "look-more")
    }

    static var catchUpEmpty: CatchUpFeed {
        CatchUpFeed(supported: true, enabled: true, offline: false, generatedAt: iso(minutesAgo: 0), groups: [], totalPages: 0, nextCursor: nil)
    }

    static let returnSummary = ReturnSummary(text: "2 mentions · 14 changes in 3 notebooks", mention: nil, changes: 14, notebooks: 3, pages: 7,
                                             openTab: .catchUp)

    static let catchUpSettings = CatchUpSettings(supported: true, catchUp: true, toast: true, pushMentions: true, pushFollowed: false)

    static let followEntries = [
        FollowEntry(id: "look", isPage: false, name: "Look reference", workspaceId: "demo-team", level: .catchUp),
        FollowEntry(id: "nb-roadmap", isPage: false, name: "Q4 roadmap", workspaceId: "demo-team", level: .all),
        FollowEntry(id: "nb-design", isPage: false, name: "Design reviews", workspaceId: "demo-team", level: .muted),
    ]
}

/// Notebook names of the fake look data (sample content, not UI text).
private enum LookCatchUpNames {
    static let lookReference = "Look reference"
    static let roadmap = "Q4 roadmap"
}
