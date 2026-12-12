import SwiftUI

// Settings → About → Third-party notices (the web's `ThirdPartyNotices.tsx`): the licences and attributions of the
// open-source packages the app ships with. The list is generated at build time (scripts/notices.mjs, run by
// crates/nv-core/build-xcframework.sh) and bundled as third-party-notices.json; it is read only when asked for.

/// The bundled notices: `{ format, packages: [{ name, version, licence, author?, url?, text? }], texts: [String] }`.
struct ThirdPartyNoticesData: Decodable {
    struct Package: Decodable, Hashable {
        let name: String
        let version: String
        let licence: String
        let author: String?
        let url: String?
        let text: Int?
    }

    let format: Int
    let packages: [Package]
    let texts: [String]

    /// The bundled file, or nil when it is missing or unreadable (a local build without it).
    static func load(bundle: Bundle = .main) -> ThirdPartyNoticesData? {
        guard let url = bundle.url(forResource: "third-party-notices", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(ThirdPartyNoticesData.self, from: data)
    }

    /// The web's filter: the name or the licence contains the text, ignoring case.
    func filtered(_ query: String) -> [Package] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return packages }
        return packages.filter { $0.name.lowercased().contains(q) || $0.licence.lowercased().contains(q) }
    }
}

/// The card under About: title and description with Show / Hide notices; open, a filter, the count and the packages,
/// each opening to its author, address and licence text.
struct ThirdPartyNoticesCard: View {
    private enum Loaded { case loading, failed, ready(ThirdPartyNoticesData) }

    @Environment(\.openURL) private var openURL
    @State private var open = false
    @State private var loaded: Loaded = .loading
    @State private var filter = ""
    @State private var expanded: Set<String> = []
    @FocusState private var filterFocused: Bool
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        SettingsCard {
            VStack(alignment: .leading, spacing: 12) {
                SettingsRow(title: L10n.aboutThirdParty, detail: L10n.aboutThirdPartyDescription(appName: "Notivelo")) {
                    Button { if open { open = false } else { show() } } label: {
                        Text(open ? L10n.aboutThirdPartyHide : L10n.aboutThirdPartyShow).font(.web(13, 500)).foregroundStyle(p.text.color)
                            .padding(.horizontal, 10).frame(height: 28)
                            .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(p.border.color, lineWidth: 1))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("notices-toggle")
                }
                if open { notices(p) }
            }
        }
    }

    @ViewBuilder
    private func notices(_ p: Palette) -> some View {
        switch loaded {
        case .loading:
            Text(L10n.aboutThirdPartyLoading).font(.web(13)).foregroundStyle(p.textMuted.color)
        case .failed:
            Text(L10n.aboutThirdPartyUnavailable).font(.web(13)).foregroundStyle(p.textMuted.color)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("notices-unavailable")
        case let .ready(data):
            let shown = data.filtered(filter)
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .bottom, spacing: 12) {
                    DialogField(label: L10n.aboutThirdPartyFilter, placeholder: "", text: $filter, focused: $filterFocused)
                        .accessibilityIdentifier("notices-filter")
                    Text(L10n.aboutThirdPartyCount(count: shown.count)).font(.web(13)).foregroundStyle(p.textMuted.color)
                        .frame(height: 34)
                        .accessibilityIdentifier("notices-count")
                }
                let list = LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(shown, id: \.self) { pkg in
                        row(pkg, data, p)
                        Rectangle().fill(p.border.color).frame(height: 1)
                    }
                }
                let cap = max(240, mainScreenSize.height * 0.6)
                Group {
                    // The web's 60 vh box. A long list scrolls in a fixed height (inside Settings' own scroll view a nested
                    // one would shrink to nothing); a short one (closed rows are about 37 pt) just grows, open rows included.
                    if CGFloat(shown.count) * 37 > cap {
                        ScrollView { list }.frame(height: cap)
                    } else {
                        list
                    }
                }
                .overlay(alignment: .top) { Rectangle().fill(p.border.color).frame(height: 1) }
            }
        }
    }

    private func row(_ pkg: ThirdPartyNoticesData.Package, _ data: ThirdPartyNoticesData, _ p: Palette) -> some View {
        let key = "\(pkg.name)@\(pkg.version)"
        let isOpen = expanded.contains(key)
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                if isOpen { expanded.remove(key) } else { expanded.insert(key) }
            } label: {
                HStack(spacing: 6) {
                    Icon(isOpen ? "chevron-down" : "chevron-right", 13, p.textMuted.color)
                    Text(pkg.name).font(.web(13.5, 500)).foregroundStyle(p.text.color)
                    Text("\(pkg.version) · \(pkg.licence)").font(.web(12.5)).foregroundStyle(p.textMuted.color).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("notices-package-\(pkg.name)")
            if isOpen {
                VStack(alignment: .leading, spacing: 8) {
                    if pkg.author != nil || pkg.url != nil {
                        HStack(spacing: 0) {
                            if let author = pkg.author { Text(L10n.aboutThirdPartyBy(author: author)) }
                            if pkg.author != nil, pkg.url != nil { Text(" · ") }
                            if let link = pkg.url, link.hasPrefix("https://"), let url = URL(string: link) {
                                Button { openURL(url) } label: { Text(link).foregroundStyle(p.accent.color).lineLimit(1).truncationMode(.middle) }
                                    .buttonStyle(.plain)
                            }
                        }
                        .font(.web(12.5)).foregroundStyle(p.text2.color)
                    }
                    if let i = pkg.text, data.texts.indices.contains(i) {
                        let text = Text(data.texts[i]).font(.system(size: 11, design: .monospaced)).lineSpacing(5)
                            .foregroundStyle(p.textMuted.color)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                            .accessibilityIdentifier("notices-text")
                        // The web's 320 px box: a long text scrolls in it (a fixed height, as for the list).
                        if data.texts[i].filter(\.isNewline).count > 18 {
                            ScrollView { text }.frame(height: 320)
                        } else {
                            text
                        }
                    } else {
                        Text(L10n.aboutThirdPartyNoText(licence: pkg.licence)).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    }
                }
                .padding(.leading, 19).padding(.bottom, 12)
            }
        }
    }

    private func show() {
        open = true
        if case .ready = loaded { return }
        loaded = .loading
        DispatchQueue.global(qos: .userInitiated).async {
            let data = ThirdPartyNoticesData.load()
            DispatchQueue.main.async { loaded = data.map { .ready($0) } ?? .failed }
        }
    }
}
