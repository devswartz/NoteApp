import NotiveloCore
import SwiftUI

// Workspace icon, colour and the user's own workspace order (the web's src/components/WorkspaceIcon.tsx and
// src/store/workspaceOrder.ts; core: crates/nv-core/src/workspace_look.rs). Every workspace has an icon tile (a preset or
// one emoji, the folder when none) and an optional colour; owners and admins change them. The core's workspace lists come
// in the user's order already, so only the icons and the "Move up" / "Move down" calls live here.

/// What the core last said about icons, colours and order (`cachedWorkspaceLooks`, then `refreshWorkspaceLooks`).
@Observable
final class WorkspaceLookStore {
    static let shared = WorkspaceLookStore()
    private(set) var looks: [String: WorkspaceLook] = [:]
    private(set) var order: [String] = []

    func set(_ v: WorkspaceLooks) {
        looks = Dictionary(v.looks.map { ($0.workspaceId, $0) }, uniquingKeysWith: { a, _ in a })
        order = v.order
    }
}

extension SessionModel {
    /// Icons, colours and the order: the stored copy at once, then the server's (at launch, at sign-in and when
    /// Settings > Workspaces opens). A new order from the account re-sorts the lists.
    func loadWorkspaceLooks() {
        let store = WorkspaceLookStore.shared
        if let cached = local({ $0.cachedWorkspaceLooks() }) { store.set(cached) }
        call({ try $0.refreshWorkspaceLooks() }) { result in
            guard case let .success(v) = result else { return }
            let moved = v.order != store.order
            store.set(v)
            if moved { self.showWorkspaceOrder() }
        }
    }
}

// MARK: The tile

/// A workspace's icon tile at `size` points: the preset glyph or the emoji, tinted with the workspace's colour (neutral
/// without one). Never a notebook's letter tile, so a workspace doesn't look like a notebook.
struct WorkspaceIcon: View {
    private let workspaceId: String?
    private let givenIcon: String?
    private let givenColor: String?
    let size: CGFloat
    let palette: Palette

    /// The tile of one of the user's workspaces (follows the store).
    init(_ workspaceId: String, _ size: CGFloat, _ palette: Palette) {
        self.workspaceId = workspaceId
        givenIcon = nil
        givenColor = nil
        self.size = size
        self.palette = palette
    }

    /// A tile for this icon and colour (the picker's options).
    init(icon: String?, color: String?, _ size: CGFloat, _ palette: Palette) {
        workspaceId = nil
        givenIcon = icon
        givenColor = color
        self.size = size
        self.palette = palette
    }

    var body: some View {
        let look = workspaceId.flatMap { WorkspaceLookStore.shared.looks[$0] }
        let icon = workspaceId == nil ? givenIcon : look?.icon
        let hex = workspaceId == nil ? givenColor : look?.iconColor
        let emoji = workspaceIconEmoji(icon: icon)
        let tint = hex.map { PlatformColor(css: $0).color }
        let shape = RoundedRectangle(cornerRadius: WorkspaceIconRules.radius(size), style: .continuous)
        let glyph = WorkspaceIconRules.glyphSize(size, emoji: emoji != nil)
        ZStack {
            shape.fill(tint?.opacity(WorkspaceIconRules.fillShare(emoji: emoji != nil)) ?? palette.bgHover.color)
            shape.strokeBorder(tint?.opacity(WorkspaceIconRules.borderShare) ?? palette.border.color, lineWidth: 1)
            if let emoji {
                Text(emoji).font(.system(size: glyph)).lineLimit(1).fixedSize()
            } else {
                Icon(WorkspaceIconRules.glyph(preset: workspaceIconPreset(icon: icon)), glyph, tint ?? palette.text2.color)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

// MARK: The picker

/// The icon and colour chooser: the presets, "Emoji…", and the colours with "No colour". Every pick is reported at once.
struct WorkspaceIconPicker: View {
    let icon: String?
    let color: String?
    var disabled = false
    let pick: (_ icon: String?, _ color: String?) -> Void
    @Environment(\.phoneLayout) private var phone
    @State private var emojiOpen: Bool
    @State private var typed: String
    let theme = Theme.shared

    init(icon: String?, color: String?, disabled: Bool = false, pick: @escaping (_ icon: String?, _ color: String?) -> Void) {
        self.icon = icon
        self.color = color
        self.disabled = disabled
        self.pick = pick
        let emoji = workspaceIconEmoji(icon: icon)
        _emojiOpen = State(initialValue: emoji != nil)
        _typed = State(initialValue: emoji ?? "")
    }

    private var emoji: String? { workspaceIconEmoji(icon: icon) }
    private var typedOk: Bool { isSingleEmoji(text: typed.trimmingCharacters(in: .whitespaces)) }

    var body: some View {
        let p = theme.chrome
        let presets = workspaceIconPresets()
        let colors = workspaceIconColors()
        VStack(alignment: .leading, spacing: 10) {
            // One row when it fits, else two (the web's grid wraps).
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    ForEach(presets, id: \.id) { presetOption($0, p) }
                    emojiButton(p)
                }
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) { ForEach(presets.prefix(5), id: \.id) { presetOption($0, p) } }
                    HStack(spacing: 6) {
                        ForEach(presets.dropFirst(5), id: \.id) { presetOption($0, p) }
                        emojiButton(p)
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(L10n.workspaceIconTitle)
            if emojiOpen && !disabled { emojiField(p) }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    noColour(p)
                    ForEach(colors, id: \.self) { swatch($0, p) }
                }
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        noColour(p)
                        ForEach(colors.prefix(4), id: \.self) { swatch($0, p) }
                    }
                    HStack(spacing: 6) { ForEach(colors.dropFirst(4), id: \.self) { swatch($0, p) } }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(L10n.workspaceIconColour)
        }
        .opacity(disabled ? 0.6 : 1)
        .disabled(disabled)
    }

    private func option<Inner: View>(_ on: Bool, _ label: String, _ p: Palette, _ action: @escaping () -> Void,
                                     @ViewBuilder _ inner: () -> Inner) -> some View {
        let edge: CGFloat = phone ? 46 : 40
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        return Button(action: action) {
            inner()
                .frame(width: edge, height: edge)
                .background(on ? p.accentSoft.color : Color.clear, in: shape)
                .overlay(shape.strokeBorder(on ? p.accent.color : Color.clear, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func presetOption(_ preset: WorkspaceIconPreset, _ p: Palette) -> some View {
        // No icon is the folder; an emoji selects none of the presets.
        let on = emoji == nil && workspaceIconPreset(icon: icon) == preset.id
        return option(on, preset.label, p, {
            emojiOpen = false
            pick(preset.id, color)
        }) {
            WorkspaceIcon(icon: preset.id, color: color, 28, p)
        }
    }

    private func emojiButton(_ p: Palette) -> some View {
        option(emoji != nil, L10n.workspaceIconEmoji, p, { emojiOpen = true }) {
            if emoji != nil {
                WorkspaceIcon(icon: icon, color: color, 28, p)
            } else {
                Icon("face-slightly-smiling-plus", 17, p.text2.color)
                    .frame(width: 28, height: 28)
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(p.borderStrong.color, style: StrokeStyle(lineWidth: 1, dash: [3, 3])))
            }
        }
    }

    private func emojiField(_ p: Palette) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            TextField("", text: $typed, prompt: Text(L10n.workspaceIconEmojiPlaceholder).foregroundStyle(p.textPlaceholder.color))
                .textFieldStyle(.plain)
                .font(.web(18))
                .foregroundStyle(p.text.color)
                .tint(p.accent.color)
                .padding(.horizontal, 10).frame(height: phone ? 44 : 36)
                .frame(maxWidth: 220)
                .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                .accessibilityLabel(L10n.workspaceIconEmoji)
                .onChange(of: typed) { _, new in
                    if let stored = workspaceEmojiIcon(text: new), stored != icon { pick(stored, color) }
                }
            if !typed.isEmpty && !typedOk {
                Text(L10n.workspaceIconEmojiError).font(.web(12.5)).foregroundStyle(p.textMuted.color)
            } else {
                #if os(macOS)
                Text(L10n.workspaceIconEmojiHintMac).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                #endif
            }
        }
    }

    private func dot<Fill: ShapeStyle>(_ on: Bool, _ label: String, _ fill: Fill, _ border: Color, _ check: Color, _ p: Palette,
                                       _ action: @escaping () -> Void) -> some View {
        let edge: CGFloat = phone ? 30 : 24
        return Button(action: action) {
            Circle().fill(fill)
                .overlay(Circle().strokeBorder(border, lineWidth: 1))
                .overlay { if on { Icon("check", 12, check) } }
                .frame(width: edge, height: edge)
                .overlay(Circle().stroke(on ? p.accent.color : Color.clear, lineWidth: 2).padding(-4))
                .padding(2)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func noColour(_ p: Palette) -> some View {
        dot(color == nil, L10n.workspaceIconNoColour, p.bgHover.color, p.border.color, p.text2.color, p) { pick(icon, nil) }
    }

    private func swatch(_ hex: String, _ p: Palette) -> some View {
        dot(color?.lowercased() == hex, "\(L10n.workspaceIconColour) \(hex)", PlatformColor(css: hex).color, Color.black.opacity(0.12), Color.white, p) { pick(icon, hex) }
    }
}

// MARK: Settings > Workspaces > General

/// The "Icon" card: the picker for owners and admins (each pick is saved at once), shown but not changeable for the others.
struct WorkspaceIconSettings: View {
    let workspace: Workspace?
    let admin: Bool
    @Environment(SessionModel.self) private var session
    @State private var error: String?

    var body: some View {
        let look = workspace.flatMap { WorkspaceLookStore.shared.looks[$0.id] }
        SettingsCard(title: L10n.workspaceIconTitle, detail: admin ? L10n.workspaceIconHelp
            : L10n.workspaceIconHelpLocked) {
            VStack(alignment: .leading, spacing: 8) {
                WorkspaceIconPicker(icon: look?.icon, color: look?.iconColor, disabled: !admin) { icon, color in save(icon, color) }
                    // An emoji set on another device opens the emoji field here too.
                    .id(workspace?.id ?? "")
                if let error { SheetNote(text: error, danger: true) }
            }
        }
    }

    private func save(_ icon: String?, _ color: String?) {
        guard admin, let ws = workspace?.id else { return }
        error = nil
        session.call({ try $0.setWorkspaceLook(workspaceId: ws, icon: icon, iconColor: color) }) { result in
            switch result {
            case let .success(v): WorkspaceLookStore.shared.set(v)
            case let .failure(e): if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
            }
        }
    }
}
