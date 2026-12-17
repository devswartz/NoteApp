import NotiveloCore
import SwiftUI

/// What a task line draws besides its title (the web's chips): priority, assignee, checklist count.
struct TaskDecor: Equatable {
    var priority: UInt8 = 4
    var assignee: String?
    var assigneeColor: PlatformColor?
    var checklist: (done: UInt32, total: UInt32)?
    /// Cut (Excel-style): drawn faded with a dashed outline until pasted (task model, `NoteTasks.cut`).
    var cut = false
    /// Picked for the note's bulk bar.
    var picked = false
    /// A subtask: no "Add subtask" chip (subtasks are one level deep).
    var subtask = false
    /// Selection mode is on (the Task menu's "Select tasks"): the line is drawn as a card to pick (an accent outline).
    var selecting = false
    /// Completed, on a page whose "Show completed tasks" is off: the line and its notes are hidden.
    var hiddenDone = false
    /// Flashed after going to the line from the Tasks view (`TaskFlash`): how strong the yellow wash is, 0 for none.
    var flash: CGFloat = 0

    /// The pills after the assignee (the first three tags and "+N"; `taskLineTags`).
    var tags: LineTags?

    static func == (a: TaskDecor, b: TaskDecor) -> Bool {
        a.priority == b.priority && a.assignee == b.assignee && a.checklist?.done == b.checklist?.done && a.checklist?.total == b.checklist?.total
            && a.cut == b.cut && a.picked == b.picked && a.subtask == b.subtask && a.selecting == b.selecting && a.hiddenDone == b.hiddenDone
            && a.flash == b.flash && a.tags == b.tags
    }
}

/// A page: the top bar, then the canvas (title, sub-line, boxes) on the page's colour. In Hybrid
/// the page is inset 6 pt with rounded top corners and a shadow (LOOK.md 0.3).
struct PageScreen: View {
    let pageId: String
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    @Environment(\.phoneLayout) private var phone
    @State var live: LivePageModel?
    @State var sample: SamplePageScreen.Sample?
    let theme = Theme.shared
    private let comments = CommentsModel.shared

    private var meta: PageMeta? { session.shownTree?.pages.first { $0.id == pageId } }

    /// Open and in sync (or under BDD) with its info loaded: a page made from a template can be filled.
    private var readyToFill: Bool {
        let synced: Bool = live?.state == .live || Bdd.on
        return synced && live?.info != nil
    }

    /// Whether the page's row is known yet.
    private var metaKnown: Bool { meta != nil }

    /// The locked-page keep-alive runs while this is true.
    private var keepsLockAlive: Bool { session.locksOpen && meta?.locked == true }

    /// Who else is on the page (ids), to end following someone who left.
    private var peopleIds: [String] {
        guard let people = live?.people else { return [] }
        return people.map { $0.id }
    }

    // One long modifier chain here was more than Xcode 26's type checker would take ("unable to type-check this expression in
    // reasonable time"), so the body is three stages, each type-checked on its own: the framed page, its overlays and sheets,
    // and what it reacts to. Same modifiers, same order.
    var body: some View {
        reactions(overlays(framedPage))
    }

    /// The page columns on the page's colour; in Hybrid inset 6 pt with rounded top corners, a shadow and an outline.
    private var framedPage: some View {
        let snapshot: PageSnapshot? = currentSnapshot
        let palette: Palette = theme.page.tinted(snapshot?.info.settings.color ?? "none")
        let hybrid: Bool = theme.isHybrid && !phone
        let corner: CGFloat = hybrid ? 12 : 0
        let shape = UnevenRoundedRectangle(cornerRadii: .init(topLeading: corner, bottomLeading: 0, bottomTrailing: 0, topTrailing: corner), style: .continuous)
        let shadow: Color = hybrid ? Color.black.opacity(0.45) : .clear
        let outline: Color = hybrid ? Color.black.opacity(0.55) : .clear
        let inset: CGFloat = hybrid ? 6 : 0
        let backdrop = shape.fill(palette.bg.color)
            .shadow(color: shadow, radius: 12, x: 0, y: 6)
            .overlay(shape.stroke(outline, lineWidth: 1).padding(-0.5))
        return pageColumns(snapshot, palette)
            .background(palette.bg.color)
            .clipShape(shape)
            .background(backdrop)
            .padding(.top, inset).padding(.horizontal, inset)
    }

    /// Opening the page, find, the bulk bar, the "Move to page…" sheet and the ⇧⌘A shortcut.
    private func overlays<V: View>(_ content: V) -> some View {
        content
        .onAppear {
            MediaHub.shared.configure(session: session, shell: shell, pageId: pageId)
            openPage()
            session.checkTaskModel()
        }
        .modifier(PageFindLayer(pageId: pageId))
        // The note's bulk bar while task lines are picked (task model, TaskModel.swift).
        .overlay(alignment: .bottom) {
            let nt = NoteTasks.shared
            if !nt.picks(on: pageId).isEmpty || (nt.sticky && nt.pickPage == pageId) { NoteBulkBar(palette: theme.chrome, pageId: pageId).coversCanvas() }
        }
        // The Task menu's "Move to page…" (the bulk bar has its own).
        .background {
            Color.clear.sheet(isPresented: Binding(get: { NoteTasks.shared.moving != nil }, set: { if !$0 { NoteTasks.shared.moving = nil } })) {
                TaskMovePicker(palette: theme.chrome, exclude: pageId) { page in
                    let ids = NoteTasks.shared.moving ?? []
                    NoteTasks.shared.moving = nil
                    if let page, !ids.isEmpty { session.moveTasks(ids, toPage: page, shell: shell) }
                }
            }
        }
        // ⇧⌘A: every task line on the page (the Task menu's "Select all tasks on page").
        .background {
            Button("") {
                if let all = TaskLineHub.pageTaskIds?(), !all.isEmpty { NoteTasks.shared.selectAll(all, page: pageId) }
            }
            .keyboardShortcut("a", modifiers: [.command, .shift])
            .opacity(0).accessibilityHidden(true)
        }
    }

    /// The page and its people, templates, locks and sync.
    private func reactions<V: View>(_ content: V) -> some View {
        content
        .onChange(of: pageId) { _, id in MediaHub.shared.pageId = id }
        // Following someone who left the page ends.
        .onChange(of: peopleIds) { _, ids in
            if let f = CanvasNav.shared.following, !ids.contains(f.id), !session.preview { CanvasNav.shared.stopFollowing() }
        }
        // A page just made from a template or a section default is filled once it is open and in sync.
        .onChange(of: readyToFill, initial: true) { _, ready in
            if ready, let live {
                TemplatesModel.shared.consume(pageId: pageId, host: live, session, shell)
                PrintoutImport.shared.consume(pageId: pageId, host: live, shell)
            }
        }
        .onChange(of: session.locksOpen) { _, open in locksChanged(open) }
        // A page whose row arrives after the page was shown (a link, an id the sync just replaced): open it then.
        .onChange(of: metaKnown) { _, known in if known, live == nil { openPage() } }
        // While a locked page is open, ask the server about once a minute so it stays unlocked.
        .task(id: keepsLockAlive) {
            guard session.locksOpen, meta?.locked == true else { return }
            while !_Concurrency.Task.isCancelled {
                try? await _Concurrency.Task.sleep(nanoseconds: 60_000_000_000)
                if _Concurrency.Task.isCancelled { break }
                session.keepLocksAlive()
            }
        }
        .onDisappear { pageGone() }
    }

    /// The page column (top bar, canvas) with the comments panel beside it (the iPad's side panel) or over it (the phone's sheet).
    @ViewBuilder
    private func pageColumns(_ snapshot: PageSnapshot?, _ palette: Palette) -> some View {
        HStack(spacing: 0) {
            VStack(spacing: 0) {
                // "Page not found" shows only its message, not Saved, Tasks, Comments and Share (audit #72).
                if !pageMissing(snapshot) {
                    PageTopBar(meta: meta, palette: palette, status: status, taskCount: taskCount, phone: phone,
                               people: session.preview ? shell.presenceList(session) : (live?.people ?? []))
                }
                canvasLayers(snapshot, palette)
            }
            if comments.open && !phone { CommentsPanel(palette: theme.chrome, phone: false) }
        }
        .overlay(alignment: .bottom) {
            if comments.open && phone { CommentsPanel(palette: theme.chrome, phone: true, maxHeight: mainScreenSize.height * 0.55) }
        }
    }

    /// The page can't be shown: gone, or a share that ended (the same cases as `content`'s "not found").
    private func pageMissing(_ snapshot: PageSnapshot?) -> Bool {
        guard snapshot == nil else { return false }
        if let sample, case .failure = sample.page { return true }
        if let live, case .ended = live.state { return true }
        return false
    }

    private func locksChanged(_ open: Bool) {
        if open {
            openPage()
        } else if meta?.locked == true {
            // Locked again: the page closes and the unlock prompt comes back.
            comments.detach(pageId: pageId)
            live?.close()
            live = nil
        }
    }

    private func pageGone() {
        comments.detach(pageId: pageId)
        if shell.openLive === live { shell.openLive = nil }
        if let live, PageHistory.shared.host === live { PageHistory.shared.host = nil }
        live?.close()
        live = nil
        EditorFocus.shared.set(nil)
        CanvasNav.shared.reset()
    }

    /// The canvas with what floats over it: the follow chip, the backlinks bar, the outline.
    @ViewBuilder
    private func canvasLayers(_ snapshot: PageSnapshot?, _ palette: Palette) -> some View {
        ZStack(alignment: .topTrailing) {
            content(snapshot, palette)
            FollowChip().coversCanvas().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            if showsBacklinks(snapshot) {
                BacklinksBar(pageId: pageId, palette: palette).coversCanvas().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            }
            if let snapshot, showsOutline(snapshot) {
                PageOutline(headings: snapshot.info.headings, palette: palette, live: live).coversCanvas().padding(.top, 33).padding(.trailing, 18)
            }
        }
    }

    private func showsBacklinks(_ snapshot: PageSnapshot?) -> Bool {
        snapshot != nil && meta != nil && (sample == nil || LookData.state == "backlinks")
    }

    private func showsOutline(_ snapshot: PageSnapshot) -> Bool {
        guard snapshot.info.headings.count >= 3, !phone, !shell.outlineHidden else { return false }
        return (shell.frames["page-canvas"]?.width ?? 1000) >= 700
    }

    private var currentSnapshot: PageSnapshot? {
        if let sample, case let .success(page) = sample.page, let s = page.snapshot {
            // The look seed points the corpus page link at the first page ("Canvas").
            return PageSnapshot(id: s.id, title: s.title, info: s.info, tasks: s.tasks, pageTitles: ["page-2": "Canvas"], document: s.document)
        }
        return live?.snapshot
    }

    /// "Start with a template": an empty page that can be edited (the look state shows it on the corpus's empty page). Empty means
    /// nothing in any box, no ink, no task, as the box editors hold it now (`BoxFill`, set on every keystroke), not only the page as
    /// last read: local typing doesn't come back as a page change, so the snapshot alone kept the picker over typed text.
    private func showsTemplatePicker(_ snapshot: PageSnapshot) -> Bool {
        // Drawing mode keeps the page clean; the picker comes back after it if the page is still empty.
        if InkTool.shared.barOpen { return false }
        let typed = editHost?.fill.hasContent ?? [:]
        if LookData.state == "templates" { return snapshot.isBlank(typed: typed) }
        guard !session.preview, let live, meta != nil, session.canEditTree, live.savesBoxes, live.state == .live else { return false }
        return snapshot.isBlank(typed: typed)
    }

    private var editHost: PageEditHost? {
        if let host = sample?.host { return host }
        return live
    }

    /// Open tasks on this page (the web's count: tasks whose page is this one). A live page's snapshot holds the task lines
    /// of the whole workspace (any task can be written on it), so only a bundled corpus page counts its own lines.
    private var taskCount: Int {
        if sample != nil, let s = currentSnapshot {
            return s.tasks.values.filter { line in
                if case let .shown(_, done, _) = line { return !done }
                return false
            }.count
        }
        return session.openTaskCount(page: pageId)
    }

    private var status: String {
        if LookData.state == "offline-banner" { return "Offline" }
        guard let live else { return "Saved" }
        // BDD mode: pages are kept on the device (no server), which is "saved" for the scenarios.
        if Bdd.on { return "Saved" }
        switch live.state {
        case .live: return "Saved"
        case .connecting: return "Connecting…"
        case .offline: return "Offline"
        case .ended: return "Offline"
        case .waiting: return session.isOffline ? "Offline" : "Connecting…"
        }
    }

    private func openPage() {
        EditorMarks.selfMentionIds = session.preview ? ["u1"] : Set([session.shownUser?.id ?? ""])
        if let name = LookData.caseName(pageId) {
            if sample == nil { sample = SamplePageScreen.Sample(name: name) }
            return
        }
        // A page of the tree, or one shared with this person from another workspace ("Shared with me").
        let shared = session.sharedPages.first { $0.id == pageId }
        guard meta != nil || shared != nil, meta?.locked != true || session.locksOpen, live == nil else { return }
        let m = LivePageModel(pageId: pageId, title: meta?.title ?? shared?.title ?? "", session: session)
        live = m
        shell.openLive = m
        m.open()
        session.refreshTasks()
        if !session.preview { comments.attach(session, pageId: pageId) }
    }

    private func decor(_ snapshot: PageSnapshot) -> [String: TaskDecor] {
        var out: [String: TaskDecor] = [:]
        let me = session.shownUser
        let nt = NoteTasks.shared
        let picks = Set(nt.picks(on: pageId))
        let selecting = nt.selectMode(on: pageId)
        let hideDone = HideDoneTasks.shared.isOn(pageId)
        let flash = TaskFlash.shared.flashing
        for t in session.shownTasks {
            var d = TaskDecor(priority: t.priority)
            if session.preview || (t.assigneeId != nil && t.assigneeId == me?.id) {
                d.assignee = me?.name
                d.assigneeColor = me.map { PlatformColor(css: $0.color) }
            }
            if let total = t.checklistTotal, total > 0 { d.checklist = (t.checklistDone ?? 0, total) }
            d.cut = nt.cut.contains(t.id)
            d.picked = picks.contains(t.id)
            d.subtask = t.parentId != nil
            d.selecting = selecting
            d.hiddenDone = hideDone && session.isDone(t)
            if flash?.id == t.id { d.flash = flash?.level ?? 0 }
            // Tags of this workspace's tasks (the shared tag list; deleted ids are skipped by the core).
            if !t.tagIds.isEmpty, !session.tags.isEmpty { d.tags = taskLineTags(tagIds: t.tagIds, tags: session.tags) }
            out[t.id] = d
        }
        // The page's task lines whose task is not in the task list (another workspace's, a shared notebook's, or not loaded
        // yet) still fade while cut, show picks and the select box: Windows and Android read the cut set for every line.
        for id in snapshot.tasks.keys where out[id] == nil {
            var d = TaskDecor()
            d.cut = nt.cut.contains(id)
            d.picked = picks.contains(id)
            d.selecting = selecting
            if flash?.id == id { d.flash = flash?.level ?? 0 }
            out[id] = d
        }
        if session.preview {
            // Corpus task ids (t1, tb …) aren't the demo tasks: the look seed assigns them all to the demo user.
            for id in ["t1", "t2", "t3", "tb"] {
                out[id] = TaskDecor(priority: 4, assignee: me?.name, assigneeColor: me.map { PlatformColor(css: $0.color) },
                                    checklist: id == "t1" ? (done: UInt32(1), total: UInt32(2)) : nil)
            }
        }
        return out
    }

    @ViewBuilder
    private func content(_ snapshot: PageSnapshot?, _ palette: Palette) -> some View {
        if let meta, meta.locked, !session.locksOpen {
            UnlockPrompt(palette: palette, title: meta.title) { shell.openSettings("security") }
        } else if let snapshot {
            let title = meta?.title ?? snapshot.title
            let edited = meta.map { "Edited \(Due.ago($0.updatedAt))" + (session.preview ? " by you" : "") } ?? "Edited just now by you"
            // "Add icon" above the title: for a page of the tree that can be edited (the look states keep their own).
            // The web's `canEdit` (audit #2): a viewer, a View only notebook or a view-only page share gets a read-only canvas.
            let pageEditable = sample != nil || session.canEdit(page: pageId)
            let canEditIcon = pageEditable && meta != nil && sample == nil && LookData.state == nil && (!session.preview || Bdd.on) && session.canEditTree && (editHost?.savesBoxes ?? false)
            let onIcon: ((CGRect) -> Void)? = canEditIcon ? { iconTapped($0) } : nil
            let onRename: ((String, String) -> Void)? = canEditIcon ? { id, text in shell.commitRename(.page, id, to: text, session) } : nil
            let onTaskToggle: ((String) -> Void)? = pageEditable && editHost?.savesBoxes == true && (!session.preview || Bdd.on) && session.workspace?.role != "viewer" ? { toggleTask($0) } : nil
            PageCanvas(page: snapshot, host: editHost, title: title, subline: edited, palette: palette,
                       decor: decor(snapshot), showAddIcon: phone || canEditIcon || ((LookData.state?.hasPrefix("edit") ?? false)), icon: meta?.icon,
                       onIcon: onIcon, onRename: onRename, stacked: phone, notify: { shell.say($0) }, onTaskToggle: onTaskToggle,
                       onTaskChip: session.preview ? nil : { (id: String, kind: BoxTaskChip.Kind, rect: CGRect) in
                           // The line's date, flag and avatar act in place (their picker at the chip, as on a Tasks row);
                           // only the expand icon opens the task's panel (Devon's task-row spec, 2026-12-10).
                           if let pick = TaskPick(chip: kind) {
                               // A viewer's chips show, they don't change anything.
                               guard onTaskToggle != nil, let task = session.shownTasks.first(where: { $0.id == id }), !task.locked else { return }
                               shell.frames[Shell.rowAnchor(id, pick)] = rect
                               shell.openRowPick(task, pick, session)
                           } else if kind == .open {
                               shell.openTask(id)
                           }
                       },
                       onTaskMenu: session.preview ? nil : { (id: String, rect: CGRect) in
                           shell.frames["task-line-menu"] = rect
                           shell.menu = .taskLine(id, pageId)
                       }, canEdit: pageEditable)
                .anchor("page-canvas", shell)
                .overlay(alignment: .topLeading) {
                    if showsTemplatePicker(snapshot) { TemplatePickerView(pageId: pageId, host: editHost) }
                }
        } else if let sample, case .failure = sample.page {
            notFound(palette)
        } else if let live, case .ended = live.state {
            notFound(palette)
        } else if let live, live.state == .waiting {
            message("Not synced yet", "This page was made offline. You can write on it once it has synced.", palette)
        } else if let live, case let .offline(text) = live.state {
            message("Offline", (text.isEmpty ? "This page hasn’t been opened on this device yet." : text) + "\nTrying again…", palette)
        } else {
            // `.page-loading`: an empty page until the document is there.
            Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// A tap on a task's circle on the page: ticks or unticks it, unless the task is locked.
    private func toggleTask(_ id: String) {
        guard let task = session.shownTasks.first(where: { $0.id == id }), !task.locked else { return }
        shell.toggleDone(task, session)
    }

    /// The icon row was tapped (its frame in the canvas): the emoji picker opens under it.
    private func iconTapped(_ r: CGRect) {
        let c = shell.frames["page-canvas"] ?? .zero
        shell.frames["page-icon"] = r.offsetBy(dx: c.minX, dy: c.minY)
        shell.menu = .pageIcon(pageId)
    }

    /// `.empty-page`: "Page not found", why, and a way out (PageView.tsx).
    private func notFound(_ p: Palette) -> some View {
        VStack(spacing: 8) {
            Text("Page not found").font(.web(20, 700)).foregroundStyle(p.text.color)
            Text("It may have been deleted, moved to a private notebook, or you don’t have access.")
                .font(.web(14)).foregroundStyle(p.textMuted.color).multilineTextAlignment(.center)
            Button { shell.route = .tasks(.today) } label: {
                Text("Go to Today").font(.web(14, 500)).foregroundStyle(p.text.color)
                    .padding(.horizontal, 12).frame(height: 32)
                    .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                    .shadowSm(p)
            }
            .buttonStyle(.plain)
            .padding(.top, 8)
        }
        .padding(.horizontal, 24).padding(.top, 80)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    private func message(_ title: String, _ text: String, _ p: Palette) -> some View {
        VStack(spacing: 8) {
            Icon("file-text", 28, p.textMuted.color)
            Text(title).font(.web(22, 700)).foregroundStyle(p.text.color)
            Text(text).font(.web(14)).foregroundStyle(p.textMuted.color).multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// The page's top bar (LOOK.md 4.4): crumbs on the left; save status, tasks, comments, Share, ⋯ on the right.
struct PageTopBar: View {
    let meta: PageMeta?
    let palette: Palette
    let status: String
    let taskCount: Int
    var phone = false
    /// Everyone else on the page.
    var people: [PagePerson] = []
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    var body: some View {
        let p = palette
        let tree = session.shownTree
        let section = meta.flatMap { m in tree?.sections.first { $0.id == m.sectionId } }
        let notebook = section.flatMap { s in tree?.notebooks.first { $0.id == s.notebookId } }
        HStack(spacing: 12) {
            if phone {
                Spacer(minLength: 0)
                Group {
                    Icon("undo-2", 18, p.text2.color).opacity(EditorFocus.shared.canUndo ? 1 : 0.4)
                        .frame(width: 32, height: 32).onTapGesture { EditorFocus.shared.undo() }
                    Icon("redo-2", 18, p.text2.color).opacity(EditorFocus.shared.canRedo ? 1 : 0.4)
                        .frame(width: 32, height: 32).onTapGesture { EditorFocus.shared.redo() }
                }
            } else {
            HStack(spacing: 6) {
                if let notebook {
                    Circle().fill(PlatformColor(css: notebook.color).color).frame(width: 8, height: 8)
                    Text(notebook.name).lineLimit(1)
                    Icon("chevron-right", 14, p.textMuted.color)
                }
                if let section { Text(section.name).lineLimit(1) }
            }
            .font(.web(13))
            .foregroundStyle(p.text2.color)
            Spacer(minLength: 0)
            }
            HStack(spacing: 6) {
                PresenceStack(people: people, max: phone ? 3 : 4, palette: p)
                if !phone {
                HStack(spacing: 5) {
                    Icon(status == "Saved" ? "check" : status == "Offline" ? "cloud-off" : "loader", 14, statusColor.color)
                    Text(status).font(.web(12)).lineLimit(1)
                }
                .fixedSize()
                .foregroundStyle(statusColor.color)
                .padding(.horizontal, 6)
                }
                iconButton("list-todo", badge: taskCount, active: CommentsModel.shared.open && shell.pageTasksTab, id: "page-tasks-button") {
                    let model = CommentsModel.shared
                    if model.open && shell.pageTasksTab {
                        model.cancel()
                        model.open = false
                    } else {
                        shell.pageTasksTab = true
                        model.open = true
                    }
                }
                iconButton("message-square", badge: CommentsModel.shared.openThreads.count, active: CommentsModel.shared.open && !shell.pageTasksTab) {
                    let model = CommentsModel.shared
                    if model.pageId == nil {
                        shell.notYet("Comments")
                    } else if model.open && !shell.pageTasksTab {
                        model.cancel()
                        model.open = false
                    } else {
                        shell.pageTasksTab = false
                        model.open = true
                        model.reload()
                    }
                }
                Button {
                    if case let .page(id) = shell.route { shell.openSheet(.sharePage(id), session, "Sharing") }
                } label: {
                    HStack(spacing: 6) {
                        Icon("user-plus", 14, p.text.color)
                        Text("Share").font(.web(13, 500)).foregroundStyle(p.text.color).fixedSize()
                    }
                    .padding(.horizontal, 10).frame(height: 28)
                    .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                    .shadowSm(p)
                }
                .buttonStyle(.plain)
                Button { shell.menu = .pageOptions } label: {
                    Icon("ellipsis", 18, p.text2.color).frame(width: 32, height: 32)
                }
                .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
                .accessibilityLabel("Page options")
                .accessibilityIdentifier("page-options")
                .anchor("page-options", shell)
            }
        }
        .padding(.leading, phone ? 16 : 20).padding(.trailing, phone ? 8 : 16)
        .frame(height: phone ? 44 : 48)
        .background(p.bg.withAlphaComponent(0.88).color)
    }

    private var statusColor: PlatformColor {
        status == "Offline" ? PlatformColor.mix(palette.warn, 0.65, palette.text) : palette.text2
    }

    private func iconButton(_ icon: String, badge: Int, active: Bool = false, id: String? = nil, _ action: @escaping () -> Void) -> some View {
        let p = palette
        return Button(action: action) {
            Icon(icon, 18, (active ? p.accent : p.text2).color)
                .frame(width: 32, height: 32)
                .background(active ? p.accentSoft.color : Color.clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(alignment: .topTrailing) {
                    if badge > 0 {
                        Text("\(badge)").font(.web(10, 600)).foregroundStyle(.white)
                            .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
                            .background(p.accentSolid.color, in: Capsule())
                            .offset(x: 2, y: -1)
                    }
                }
        }
        .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
        .optionalIdentifier(id)
        .accessibilityValue(id == nil ? "" : "\(badge)")
    }
}

/// The outline rail at the page's top right: a 16×2 bar per heading, the first in the accent.
struct OutlineBars: View {
    let count: Int
    let palette: Palette

    var body: some View {
        VStack(alignment: .trailing, spacing: 10) {
            ForEach(0..<min(count, 14), id: \.self) { i in
                RoundedRectangle(cornerRadius: 1).fill((i == 0 ? palette.accent : palette.borderStrong).color).frame(width: 16, height: 2)
            }
        }
        .frame(width: 28)
        .allowsHitTesting(false)
    }
}

/// No page selected: the Notes overview (recently edited cards, then every notebook).
struct NotesHome: View {
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        #if os(iOS)
        if phone { PhoneNotes() } else { overview }
        #else
        overview
        #endif
    }

    @ViewBuilder private var overview: some View {
        let p = theme.chrome
        let tree = session.shownTree
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("Notes").font(.web(26, 700)).tracking(-0.52).foregroundStyle(p.text.color)
                if let tree {
                    let index = TreeIndex(tree)
                    let recent = tree.pages.sorted { $0.updatedAt > $1.updatedAt }.prefix(8)
                    if !recent.isEmpty {
                        heading("Recently edited", p).padding(.top, 14)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 180), spacing: 10)], spacing: 10) {
                            ForEach(Array(recent), id: \.id) { page in
                                Button { shell.open(page: page.id) } label: {
                                    VStack(alignment: .leading, spacing: 0) {
                                        if let icon = page.icon, !icon.isEmpty { Text(icon).font(.system(size: 14)) } else { Icon("file-text", 16, p.text2.color) }
                                        Text(page.title.isEmpty ? "Untitled" : page.title).font(.web(14, 650)).foregroundStyle(p.text.color)
                                            .lineLimit(1).padding(.top, 10)
                                        Text(Due.ago(page.updatedAt)).font(.web(12.5)).foregroundStyle(p.textMuted.color).padding(.top, 8)
                                    }
                                    .padding(14)
                                    .frame(maxWidth: .infinity, minHeight: 100, alignment: .topLeading)
                                    .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(p.border.color, lineWidth: 1))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.top, 10)
                    }
                    ForEach(index.notebooks, id: \.id) { nb in
                        HStack(spacing: 8) {
                            LetterTile(letter: nb.name, fill: AnyShapeStyle(PlatformColor(css: nb.color).color), size: 18, radius: 5, fontSize: 10)
                            Text(nb.name).font(.web(14, 650)).foregroundStyle(p.text.color)
                        }
                        .padding(.top, 30).padding(.bottom, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
                        ForEach(index.sections(in: nb), id: \.id) { s in
                            HStack(spacing: 8) {
                                RoundedRectangle(cornerRadius: 2).fill(PlatformColor(css: s.color).color).frame(width: 3, height: 14)
                                Text(s.name).font(.web(13, 600)).foregroundStyle(p.text2.color)
                            }
                            .padding(.top, 14).padding(.bottom, 6)
                            ForEach(index.pages(in: s), id: \.id) { page in
                                Button { shell.open(page: page.id) } label: {
                                    HStack(spacing: 10) {
                                        Icon("file-text", 15, p.textMuted.color)
                                        Text(page.title.isEmpty ? "Untitled" : page.title).font(.web(14)).foregroundStyle(p.text.color)
                                        Spacer(minLength: 0)
                                        Text(Due.ago(page.updatedAt)).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                                    }
                                    .padding(.horizontal, 12).frame(height: 42)
                                    .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
            .padding(.top, 36).padding(.horizontal, 40).padding(.bottom, 120)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .refreshable { await session.refresh() }
    }

    private func heading(_ text: String, _ p: Palette) -> some View {
        Text(text).font(.web(13.5, 650)).foregroundStyle(p.text.color)
            .padding(.bottom, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
    }
}

/// A section with no page open: empty → "This section has no pages yet."
struct SectionScreen: View {
    let sectionId: String
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        #if os(iOS)
        if phone { PhoneSectionScreen(sectionId: sectionId) } else { empty }
        #else
        empty
        #endif
    }

    @ViewBuilder private var empty: some View {
        let p = theme.chrome
        let section = session.shownTree?.sections.first { $0.id == sectionId }
        VStack(spacing: 8) {
            Icon("file-text", 28, p.textMuted.color)
            Text(section?.name ?? "Section").font(.web(22, 700)).foregroundStyle(p.text.color)
            // Web EmptySection: say where the pages are when only its subsections (in the sidebar) have some.
            let subPages = section.flatMap { s in session.shownTree.map { TreeIndex($0).subtreeHasPages(s) } } ?? false
            Text(subPages ? "This section has no pages of its own. Its subsections, in the sidebar under it, have pages." : "This section has no pages yet.")
                .font(.web(14)).foregroundStyle(p.textMuted.color).multilineTextAlignment(.center)
            Button { shell.newPage(in: sectionId, session) } label: {
                HStack(spacing: 6) {
                    Icon("file-plus", 15, .white)
                    Text("New page").font(.web(14, 500)).foregroundStyle(.white)
                }
                .padding(.horizontal, 12).frame(height: 32)
                .background(p.accentSolid.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Find in page (⌘F, Mac): the find bar over the page's top right; it closes when another page opens. Nothing elsewhere.
private struct PageFindLayer: ViewModifier {
    let pageId: String

    func body(content: Content) -> some View {
        #if os(macOS)
        content
            .overlay(alignment: .topTrailing) {
                if PageFind.shared.open { PageFindBar().coversCanvas() }
            }
            .onChange(of: pageId) { _, _ in PageFind.shared.close() }
            .onDisappear { PageFind.shared.close() }
        #else
        content
        #endif
    }
}
