import NotiveloCore
import SwiftUI

// "Available in": the sections a saved template is offered in (src/editor/TemplateDialog.tsx). No sections ticked means every
// section. Used by "Save as template…" and by a template's "Available in…" action (core: `savePageAsTemplate` and
// `updateTemplate` take the list as `TemplateSectionScope`).

/// The ticked sections: section id → also offered in its subsections.
typealias TemplateScopePicks = [String: Bool]

enum TemplateScope {
    static func picks(_ t: TemplateInfo) -> TemplateScopePicks {
        Dictionary(t.sections.map { ($0.sectionId, $0.includeSubsections) }, uniquingKeysWith: { _, b in b })
    }

    /// The core's list: in tree order is not needed, the server keeps the set.
    static func list(_ picks: TemplateScopePicks) -> [TemplateSectionScope] {
        picks.keys.sorted().map { TemplateSectionScope(sectionId: $0, includeSubsections: picks[$0] ?? true) }
    }

    static func hint(_ picks: TemplateScopePicks) -> String {
        if picks.isEmpty { return "Every section. Tick sections to offer it only there." }
        let place = picks.count == 1 ? "this section" : "these \(picks.count) sections"
        return "Offered first in \(place), and not elsewhere."
    }
}

/// The notebooks and their sections with a tick box each; a ticked section with subsections also has "Subsections".
struct TemplateScopeList: View {
    @Binding var picks: TemplateScopePicks
    let maxHeight: CGFloat
    @Environment(SessionModel.self) private var session
    let theme = Theme.shared

    private struct Row: Identifiable {
        let id: String
        let title: String
        let level: Int
        let color: String?
        let hasKids: Bool
        let header: Bool
    }

    var body: some View {
        let p = theme.chrome
        let rows = makeRows()
        VStack(alignment: .leading, spacing: 4) {
            Text("Available in").font(.web(12.5, 500)).foregroundStyle(p.text2.color)
            Text(TemplateScope.hint(picks)).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                .fixedSize(horizontal: false, vertical: true)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { r in
                        if r.header {
                            Text(r.title).font(.web(11.5, 600)).foregroundStyle(p.textMuted.color)
                                .padding(.horizontal, 8).padding(.top, 8).padding(.bottom, 4)
                        } else {
                            sectionRow(r, p)
                        }
                    }
                }
                .padding(.horizontal, 4).padding(.bottom, 4)
            }
            .frame(maxHeight: maxHeight)
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.border.color, lineWidth: 1))
        }
    }

    private func sectionRow(_ r: Row, _ p: Palette) -> some View {
        let on = picks[r.id] != nil
        return HStack(spacing: 8) {
            Button { toggle(r.id) } label: {
                HStack(spacing: 8) {
                    TickBox(on: on, palette: p)
                    if let color = r.color {
                        RoundedRectangle(cornerRadius: 2).fill(PlatformColor(css: color).color).frame(width: 4, height: 14)
                    }
                    Text(r.title).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if on && r.hasKids {
                Button { picks[r.id] = !(picks[r.id] ?? true) } label: {
                    HStack(spacing: 6) {
                        TickBox(on: picks[r.id] ?? true, palette: p)
                        Text("Subsections").font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Also in subsections of \(r.title)")
            }
        }
        .padding(.leading, CGFloat(r.level - 1) * 18 + 4).padding(.trailing, 4)
        .frame(minHeight: 32)
    }

    private func toggle(_ id: String) {
        if picks[id] != nil { picks[id] = nil } else { picks[id] = true }
    }

    private func makeRows() -> [Row] {
        guard let tree = session.shownTree else { return [] }
        let index = TreeIndex(tree)
        var out: [Row] = []
        for nb in index.notebooks {
            let top = index.sections(in: nb)
            if top.isEmpty { continue }
            out.append(Row(id: "nb-\(nb.id)", title: nb.name, level: 1, color: nil, hasKids: false, header: true))
            add(top, 1, index, &out)
        }
        return out
    }

    private func add(_ sections: [CoreSection], _ level: Int, _ index: TreeIndex, _ out: inout [Row]) {
        for s in sections {
            let kids = index.sections(in: s)
            out.append(Row(id: s.id, title: s.name, level: level, color: s.color, hasKids: !kids.isEmpty, header: false))
            add(kids, level + 1, index, &out)
        }
    }
}

/// A square tick box (the web's checkbox).
struct TickBox: View {
    let on: Bool
    let palette: Palette

    var body: some View {
        let p = palette
        ZStack {
            RoundedRectangle(cornerRadius: 4, style: .continuous).fill(on ? p.accent.color : Color.clear)
            RoundedRectangle(cornerRadius: 4, style: .continuous).stroke(on ? p.accent.color : p.borderStrong.color, lineWidth: 1.5)
            if on { Icon("check", 11, .white) }
        }
        .frame(width: 16, height: 16)
    }
}

/// "Available in…" on a saved template: where it is offered.
struct TemplateScopeCard: View {
    let id: String
    let width: CGFloat
    let listHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var picks: TemplateScopePicks = [:]
    @State private var loaded = false
    private let model = TemplatesModel.shared

    var body: some View {
        let t = model.items.first { $0.id == id }
        DialogCard(title: "Where “\(t?.name ?? "")” is offered", width: width, close: { shell.sheet = nil }) {
            TemplateScopeList(picks: $picks, maxHeight: listHeight)
        } foot: {
            DialogButton(title: "Cancel") { shell.sheet = nil }
            DialogButton(title: "Save", style: .primary, enabled: t != nil) { if let t { model.setScope(t, picks, session, shell) } }
        }
        .onAppear {
            guard !loaded, let t else { return }
            loaded = true
            picks = TemplateScope.picks(t)
        }
    }
}
