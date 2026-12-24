import NotiveloCore
import SwiftUI

// Batch task changes on the normal Undo (the web's src/store/taskHistory.ts). Tasks live on the server, not in the page,
// so their steps are kept here. On a page a step takes a number from the page's undo counter (`LivePage.markUndoStep`),
// and `PageHistory` takes whichever is newest, this one or the page's; the Tasks screens have their own.

/// One batch change: `back` takes it back, `again` makes it once more. Both run on the session's queue (one call after
/// another there).
final class TaskStep {
    let back: (Core) throws -> Void
    let again: (Core) throws -> Void
    weak var session: SessionModel?
    /// The page counter's number (0 off a page).
    var stamp: UInt64 = 0
    /// It was taken back (and not made again).
    var undone = false

    init(session: SessionModel, back: @escaping (Core) throws -> Void, again: @escaping (Core) throws -> Void) {
        self.session = session
        self.back = back
        self.again = again
    }

    func run(redo: Bool) {
        guard let session else { return }
        let work = redo ? again : back
        session.call(work) { result in
            if case let .failure(e) = result {
                session.reportTaskError(e)
                TaskHistory.shared.drop(self)
            }
            session.refreshTasks()
        }
    }
}

@Observable
final class TaskHistory {
    static let shared = TaskHistory()
    private static let limit = 100

    private struct Stacks {
        var undo: [TaskStep] = []
        var redo: [TaskStep] = []
    }

    /// By page (its host); nil: the Tasks screens.
    private var scopes: [ObjectIdentifier?: Stacks] = [:]
    /// The page shown (nil: none). `PageHistory` keeps it.
    private(set) var page: ObjectIdentifier?

    /// A different page is shown: the last one's steps go, as its page history does.
    func show(_ next: ObjectIdentifier?) {
        guard next != page else { return }
        if let page { scopes[page] = nil }
        page = next
    }

    func record(_ step: TaskStep, on scope: ObjectIdentifier?) {
        var s = scopes[scope] ?? Stacks()
        s.undo.append(step)
        if s.undo.count > Self.limit { s.undo.removeFirst() }
        s.redo = []
        scopes[scope] = s
    }

    func top(redo: Bool, on scope: ObjectIdentifier?) -> TaskStep? {
        redo ? scopes[scope]?.redo.last : scopes[scope]?.undo.last
    }

    func can(redo: Bool) -> Bool { top(redo: redo, on: page) != nil }

    /// Take `step` off the top of one stack, onto the other, and run it.
    func perform(_ step: TaskStep, redo: Bool, on scope: ObjectIdentifier?) {
        guard top(redo: redo, on: scope) === step, var s = scopes[scope] else { return }
        if redo { s.undo.append(s.redo.removeLast()) } else { s.redo.append(s.undo.removeLast()) }
        scopes[scope] = s
        step.undone = !redo
        step.run(redo: redo)
    }

    /// The toast's Undo: that change, wherever it is in the history.
    func takeBack(_ step: TaskStep) {
        guard !step.undone else { return }
        // On top: it moves to Redo, so it can be made again.
        if top(redo: false, on: page) === step {
            PageHistory.shared.takeBack(step)
            return
        }
        drop(step)
        step.undone = true
        step.run(redo: false)
    }

    func drop(_ step: TaskStep) {
        for key in Array(scopes.keys) {
            scopes[key]?.undo.removeAll { $0 === step }
            scopes[key]?.redo.removeAll { $0 === step }
        }
    }

    /// A new change on the page: nothing there can be made again.
    func clearRedo(on scope: ObjectIdentifier?) {
        if scopes[scope]?.redo.isEmpty == false { scopes[scope]?.redo = [] }
    }

    /// Signed out.
    func clear() { scopes = [:] }
}

extension SessionModel {
    /// A batch change was made: put it on Undo. The result takes it back (the toast's Undo).
    func keepTaskStep(back: @escaping (Core) throws -> Void, again: @escaping (Core) throws -> Void) -> () -> Void {
        let step = TaskStep(session: self, back: back, again: again)
        PageHistory.shared.record(step)
        return { TaskHistory.shared.takeBack(step) }
    }

    /// The same for a change the core can take back: making it again gives the next way back.
    func keepTaskStep(_ first: TaskUndo, again: @escaping (Core) throws -> TaskUndo) -> () -> Void {
        var token = first
        return keepTaskStep(back: { try $0.undoTasks(undo: token) }, again: { token = try again($0) })
    }
}

/// Where the select bar is, so the toast can sit above it rather than over its Done button.
@Observable
final class SelectBarPlace {
    static let shared = SelectBarPlace()
    var tops: [UUID: CGFloat] = [:]
    var top: CGFloat? { tops.values.min() }
}

struct ReportsSelectBar: ViewModifier {
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .background(GeometryReader { g in
                let y = g.frame(in: .global).minY
                Color.clear
                    .onAppear { SelectBarPlace.shared.tops[id] = y }
                    .onChange(of: y) { _, y in SelectBarPlace.shared.tops[id] = y }
            })
            .onDisappear { SelectBarPlace.shared.tops[id] = nil }
    }
}
