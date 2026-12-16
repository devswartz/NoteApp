import NotiveloCore
import SwiftUI

// The language of a code block (the web's `CodeBlockView` select in src/editor/blocks.tsx, `CODE_LANGUAGES`): the ribbon shows a
// button with the language while the caret is in a code block (iPad, Mac), the floating toolbar a "Language" button (iPad, iPhone);
// both open the same list, Auto-detect first. The engine keeps it in the block's `language` attribute (`setCodeLanguage`).

/// The ribbon's language button: the code icon, the language's name and a caret.
struct CodeLanguageButton: View {
    let m: RibbonMetrics
    let language: String
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        RibbonSeparator(m: m)
        RibbonGroup(label: "Code", m: m, context: true) { button(p) }
    }

    private func button(_ p: Palette) -> some View {
        Button { shell.menu = .codeLanguage } label: {
            HStack(spacing: 4) {
                Icon("code-xml", m.icon, p.text2.color)
                if !m.small && m.words {
                    Text(CodeLanguageMenu.name(language, EditorFocus.shared.codeLanguages))
                        .font(.web(13, 500)).foregroundStyle(p.text2.color).lineLimit(1)
                }
                Icon("chevron-down", 12, p.text2.color).opacity(0.7).padding(.leading, -2)
            }
            .padding(.horizontal, m.pad)
            .frame(minWidth: m.minWidth)
            .frame(height: m.height)
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        .accessibilityLabel("Code language")
        .help(L10n.ribbonCodeLanguage)
        .anchor("rb-codeLang", shell)
    }
}

/// The language list: Auto-detect, then the languages in the web's order; a language that is not listed (set elsewhere) goes first.
struct CodeLanguageMenu: View {
    let palette: Palette
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(\.phoneLayout) private var phone

    static func name(_ id: String, _ list: [CodeLanguage]) -> String {
        list.first { $0.id == id }?.label ?? (id.isEmpty ? "Auto-detect" : id)
    }

    var body: some View {
        let p = palette
        let focus = EditorFocus.shared
        let current = focus.codeLanguage ?? ""
        let list = focus.codeLanguages
        MenuCard(palette: p, width: phone ? width - 16 : 200, radius: phone ? 16 : 12, padding: phone ? 8 : 6) {
            MenuLabel(palette: p, text: "Code language")
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if !current.isEmpty, !list.contains(where: { $0.id == current }) {
                        MenuItem(palette: p, title: current, checked: true) { shell.menu = nil }
                    }
                    ForEach(list, id: \.id) { l in
                        MenuItem(palette: p, title: l.label, checked: l.id == current) {
                            shell.menu = nil
                            focus.run("setCodeLanguage", ["language": l.id])
                        }
                    }
                }
            }
            .frame(maxHeight: phone ? 340 : 360)
        }
    }
}
