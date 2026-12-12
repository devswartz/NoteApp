import SwiftUI

// Pieces of the many-valued filter menus that the web's `KindMenu` (src/pages/tasks/FilterChips.tsx) has on top of the list:
// the Is / Is not switch (`fp-mode`) and the search box (`fp-search`, shown above 7 options).

/// "Is" and "Is not": a pill with two halves, the chosen one raised; "Is not" in the danger colour.
struct FilterModeSwitch: View {
    let palette: Palette
    let isNot: Bool
    let set: (Bool) -> Void

    var body: some View {
        HStack(spacing: 2) {
            half("Is", on: !isNot, danger: false) { set(false) }
            half("Is not", on: isNot, danger: true) { set(true) }
        }
        .padding(2)
        .background(palette.bgHover.color, in: Capsule())
        .padding(.horizontal, 4).padding(.bottom, 4)
    }

    private func half(_ title: String, on: Bool, danger: Bool, _ action: @escaping () -> Void) -> some View {
        let fg = on ? (danger ? palette.danger : palette.text) : palette.textMuted
        return Button(action: action) {
            Text(title).font(.web(13, 500)).foregroundStyle(fg.color)
                .frame(maxWidth: .infinity).frame(height: 26)
                .background(on ? palette.bgElevated.color : Color.clear, in: Capsule())
                .shadow(color: .black.opacity(on ? 0.14 : 0), radius: 1, x: 0, y: 1)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The filter menus' search box: a 30 pt field with a magnifier, accent border while focused.
struct FilterSearchField: View {
    let palette: Palette
    @Binding var text: String
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 6) {
            Icon("search", 13, palette.textMuted.color)
            TextField("Search…", text: $text)
                .textFieldStyle(.plain)
                .font(.web(13))
                .foregroundStyle(palette.text.color)
                .focused($focused)
        }
        .padding(.horizontal, 10).frame(height: 30)
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke((focused ? palette.accent : palette.border).color, lineWidth: 1))
        .padding(.horizontal, 4).padding(.bottom, 4)
    }
}
