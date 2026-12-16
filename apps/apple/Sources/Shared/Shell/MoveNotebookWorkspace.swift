import NotiveloCore
import SwiftUI

// "Move to workspace…" on a notebook's menu (the web's src/components/shell/MoveNotebookDialog.tsx): pick another of your
// workspaces, see what the move changes, confirm. The core's `moveNotebookToWorkspace` (POST
// /notebooks/:id/move-workspace) runs first as a dry run, so the confirm step lists exactly what the move will do: people
// who lose access, teams removed, tasks unassigned, tags dropped. The picker looks like the page and section "Move to…"
// card (`MoveCard`). A server from before the call answers 404 with no code: that is said plainly.

/// Workspaces a notebook could move into: your others where you can add notebooks (member or above).
func moveNotebookTargets(_ workspaces: [Workspace], from: String?) -> [Workspace] {
    workspaces.filter { $0.id != from && $0.role != "viewer" }
}

/// Drag and drop in the notebook dropdown: the payload a dragged notebook carries (prefixed so a task or other text dropped
/// there is ignored).
private let notebookDragPrefix = "notivelo-notebook:"
func notebookDragPayload(_ id: String) -> String { notebookDragPrefix + id }
func notebookDragId(_ payload: String) -> String? {
    payload.hasPrefix(notebookDragPrefix) ? String(payload.dropFirst(notebookDragPrefix.count)) : nil
}

/// Whether a dragged notebook may land on a workspace group: you Manage it, it's another workspace, and you're member or
/// above there (the same rule as the menu's "Move to workspace…"). Dropping on its own workspace does nothing.
func canDropNotebook(manages: Bool, from: String?, onto: String, _ workspaces: [Workspace]) -> Bool {
    manages && moveNotebookTargets(workspaces, from: from).contains { $0.id == onto }
}

/// The indigo→violet workspace tile (as Settings > Workspaces and the web's `WorkspaceIcon`).
private func moveWorkspaceTile(_ name: String) -> some View {
    LetterTile(letter: name,
               fill: AnyShapeStyle(LinearGradient(colors: [PlatformColor(hex: 0x6366F1).color, PlatformColor(hex: 0x8B5CF6).color],
                                                  startPoint: .topLeading, endPoint: .bottomTrailing)),
               size: 18, radius: 5, fontSize: 10)
}

struct MoveNotebookWorkspaceCard: View {
    let notebookId: String
    /// Set when the notebook was dropped on a workspace group: skips the picker and goes straight to the dry run and confirm.
    var dropTarget: String? = nil
    let width: CGFloat
    let listHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var query = ""
    @State private var target: Workspace?
    @State private var plan: NotebookWorkspaceMove?
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool
    let theme = Theme.shared

    private var notebook: Notebook? { session.tree?.notebooks.first { $0.id == notebookId } }
    private var name: String { notebook?.name ?? "" }
    private func close() { shell.sheet = nil }

    /// A bare 404 (no code) is a server from before the move call.
    private func message(_ e: Error) -> String {
        if case let .Server(status, _, code)? = e as? CoreError, status == 404, code == nil { return L10n.moveNotebookOldServer }
        return SessionModel.plainMessage(e)
    }

    var body: some View {
        if let target, let plan { confirm(target, plan) }
        else if dropTarget != nil, !dropFailed { dropWait }
        else { picker }
    }

    // MARK: Dropped on a workspace

    @State private var dropFailed = false

    /// While the dry run for a dropped notebook runs. Nothing moves until Move is pressed on the confirm step.
    private var dropWait: some View {
        let p = theme.chrome
        return DialogCard(title: L10n.moveNotebookTitle(name: name), width: width, close: close, hasFoot: false) {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(verbatim: "…").font(.web(13.5)).foregroundStyle(p.textMuted.color)
            }
        } foot: {
            EmptyView()
        }
        .onAppear {
            let from = session.workspaceOf(notebook: notebookId)
            guard let w = moveNotebookTargets(session.workspaces, from: from).first(where: { $0.id == dropTarget }),
                  session.role(notebook: notebookId) == .manage else { dropFailed = true; return }
            pick(w)
        }
        .onChange(of: error) { _, e in if e != nil { dropFailed = true } }
    }

    // MARK: Pick a workspace

    private var picker: some View {
        let p = theme.chrome
        let from = session.workspaceOf(notebook: notebookId)
        let current = session.workspaceNamed(from)
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        let targets = moveNotebookTargets(session.workspaces, from: from).filter { needle.isEmpty || $0.name.lowercased().contains(needle) }
        return DialogCard(title: L10n.moveNotebookTitle(name: name), width: width, close: close, hasFoot: false) {
            VStack(alignment: .leading, spacing: 12) {
                DialogField(label: nil, placeholder: L10n.moveNotebookFilter, text: $query, icon: "search", focused: $focused)
                ScrollView {
                    VStack(alignment: .leading, spacing: 1) {
                        if let current {
                            heading(L10n.moveNotebookNowIn, p)
                            HStack(spacing: 8) {
                                moveWorkspaceTile(current.name)
                                Text(current.name).font(.web(14)).foregroundStyle(p.accent.color).lineLimit(1)
                                Spacer(minLength: 0)
                                Icon("check", 14, p.accent.color)
                            }
                            .padding(.horizontal, 8).frame(height: 34)
                            .opacity(0.6)
                        }
                        heading(L10n.moveNotebookMoveTo, p)
                        ForEach(targets, id: \.id) { w in
                            Button { pick(w) } label: {
                                HStack(spacing: 8) {
                                    moveWorkspaceTile(w.name)
                                    Text(w.name).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 8).frame(height: 34)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
                            .disabled(busy)
                        }
                        if targets.isEmpty {
                            Text(needle.isEmpty ? L10n.moveNotebookNoTargets : L10n.moveNotebookNoMatch)
                                .font(.web(12.5)).foregroundStyle(p.textMuted.color)
                                .padding(.horizontal, 8).padding(.vertical, 6)
                        }
                    }
                }
                // As tall as its rows, up to listHeight (a ScrollView alone takes all the height it is offered; Mac audit 89).
                .frame(height: min(listHeight, CGFloat(current == nil ? 29 : 64) + 29 + CGFloat(max(targets.count, 1)) * 35))
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            EmptyView()
        }
        .onAppear { if LookData.state == nil { DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { focused = true } } }
    }

    private func heading(_ text: String, _ p: Palette) -> some View {
        Text(text).font(.web(11.5, 600)).foregroundStyle(p.textMuted.color)
            .padding(.horizontal, 8).padding(.top, 8).padding(.bottom, 4)
    }

    // MARK: Confirm

    private func confirm(_ to: Workspace, _ plan: NotebookWorkspaceMove) -> some View {
        let p = theme.chrome
        let from = session.workspaceNamed(session.workspaceOf(notebook: notebookId))
        let whatMoves = plan.movedTasks == 1 ? L10n.moveNotebookWhatMovesOne
            : plan.movedTasks > 0 ? L10n.moveNotebookWhatMovesTasks(count: plan.movedTasks) : L10n.moveNotebookWhatMoves
        let items = effects(to, plan, from: from)
        return DialogCard(title: L10n.moveNotebookConfirmTitle(name: name, to: to.name), description: whatMoves, width: width,
                          close: { if !busy { close() } }) {
            VStack(alignment: .leading, spacing: 8) {
                if items.isEmpty {
                    SheetNote(text: L10n.moveNotebookNoEffects)
                } else {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(verbatim: "•").font(.web(13.5)).foregroundStyle(p.textMuted.color)
                            (Text(item.strong.map { "\($0) " } ?? "").font(.web(13.5, 600)) + Text(item.text).font(.web(13.5)))
                                .foregroundStyle(p.text.color)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            DialogButton(title: L10n.moveNotebookBack, enabled: !busy) {
                error = nil
                self.plan = nil
                target = nil
            }
            DialogButton(title: L10n.moveNotebookConfirm, style: .primary, enabled: !busy) { move(to) }
        }
    }

    private struct Effect {
        var strong: String?
        let text: String
    }

    private func effects(_ to: Workspace, _ plan: NotebookWorkspaceMove, from: Workspace?) -> [Effect] {
        var out: [Effect] = []
        if !plan.removedAccess.isEmpty {
            let people = plan.removedAccess.joined(separator: ", ")
            out.append(Effect(strong: L10n.moveNotebookLosingAccess,
                              text: plan.removedAccess.count == 1 ? L10n.moveNotebookNotInOne(people: people, to: to.name)
                                  : L10n.moveNotebookNotIn(people: people, to: to.name)))
        }
        if !plan.teamsRemovedFromSharing.isEmpty {
            out.append(Effect(strong: L10n.moveNotebookTeamsRemoved,
                              text: L10n.moveNotebookTeamsStay(teams: plan.teamsRemovedFromSharing.joined(separator: ", "),
                                                               from: from?.name ?? L10n.moveNotebookOldWorkspace)))
        }
        if plan.sharedWithWorkspace {
            out.append(Effect(strong: nil, text: L10n.moveNotebookSharedWithWorkspace(to: to.name)))
        }
        if !plan.unassigned.isEmpty {
            let n = plan.unassigned.count
            let list = plan.unassigned.prefix(5)
                .map { "“\($0.title.isEmpty ? L10n.moveNotebookUntitled : $0.title)” (\($0.name))" }
                .joined(separator: ", ")
            out.append(Effect(strong: n == 1 ? L10n.moveNotebookUnassignedOne : L10n.moveNotebookUnassigned(count: n),
                              text: list + (n > 5 ? L10n.moveNotebookAndMore(count: n - 5) : "")))
        }
        if !plan.droppedTags.isEmpty {
            out.append(Effect(strong: L10n.moveNotebookTagsRemoved,
                              text: L10n.moveNotebookTagsRemovedWhy(to: to.name, tags: plan.droppedTags.joined(separator: ", "))))
        }
        if plan.taskTeamsRemoved > 0 {
            out.append(Effect(strong: nil, text: plan.taskTeamsRemoved == 1 ? L10n.moveNotebookTaskTeamOne
                                  : L10n.moveNotebookTaskTeam(count: plan.taskTeamsRemoved)))
        }
        return out
    }

    // MARK: Calls

    /// The dry run: what the move would do, for the confirm step.
    private func pick(_ w: Workspace) {
        busy = true
        error = nil
        let id = notebookId
        session.call({ try $0.moveNotebookToWorkspace(notebookId: id, workspaceId: w.id, dryRun: true) }) { r in
            busy = false
            switch r {
            case let .success(answer):
                target = w
                plan = answer
            case let .failure(e):
                if !(e is CancellationError) { error = message(e) }
            }
        }
    }

    /// The move: both workspaces' trees follow (the core fetches them again), then everything is synced (its tasks moved too).
    private func move(_ to: Workspace) {
        busy = true
        error = nil
        let id = notebookId
        let nbName = name
        session.changeTree(workspace: to.id, { core, _ in
            try core.moveNotebookToWorkspace(notebookId: id, workspaceId: to.id, dryRun: false)
        }) { r in
            busy = false
            switch r {
            case let .success(done):
                close()
                if session.openNotebookId == id { session.focusNotebook(id) }
                session.reload()
                let lost = done.removedAccess.count
                shell.say(lost == 0 ? L10n.moveNotebookMoved(name: nbName, to: to.name)
                    : lost == 1 ? L10n.moveNotebookMovedLostOne(name: nbName, to: to.name)
                    : L10n.moveNotebookMovedLost(name: nbName, to: to.name, count: lost))
            case let .failure(e):
                if !(e is CancellationError) { error = message(e) }
            }
        }
    }
}
