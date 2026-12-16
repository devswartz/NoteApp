import UIKit

/// "Select lines" on an iPad without a hardware keyboard: the web's Ctrl-click line picks have no touch form, so the page
/// menu's "Select lines" turns tapping a line into picking it (accent 28 %, as the keyboard picks), and this small bar
/// runs the pick actions the keys run (Copy, Cut, Delete, Indent, Outdent, Move up, Move down) and ends the mode.
/// Native only: the web has no touch version.
enum PickMode {
    static let changed = Notification.Name("PickModeChanged")
    private(set) static var on = false

    static func set(_ value: Bool) {
        guard value != on else { return }
        on = value
        NotificationCenter.default.post(name: changed, object: nil)
    }
}

final class PickBarView: UIView {
    /// A button: the action name (copy, cut, Backspace, Tab, Shift+Tab, Alt+Shift+ArrowUp/Down) or "done".
    var onAction: ((String) -> Void)?
    private(set) var barSize = CGSize.zero

    private static let items: [(icon: String, label: String, action: String)] = [
        ("copy", "Copy lines", "copy"), ("scissors", "Cut lines", "cut"), ("trash", "Delete lines", "Backspace"),
        ("list-indent-increase", "Indent lines", "Tab"), ("list-indent-decrease", "Outdent lines", "Shift+Tab"),
        ("chevron-up", "Move lines up", "Alt+Shift+ArrowUp"), ("chevron-down", "Move lines down", "Alt+Shift+ArrowDown"),
        ("check", "Done selecting lines", "done"),
    ]

    func build(palette p: Palette) {
        subviews.forEach { $0.removeFromSuperview() }
        accessibilityIdentifier = "pick-bar"
        backgroundColor = p.bgElevated
        layer.cornerRadius = 10
        layer.borderWidth = 1
        layer.borderColor = p.border.cgColor
        layer.shadowColor = (p.isDark ? UIColor.black : UIColor(hex: 0x0F0F1E)).cgColor
        layer.shadowOpacity = p.isDark ? 0.55 : 0.2
        layer.shadowRadius = 20
        layer.shadowOffset = CGSize(width: 0, height: 12)
        var x: CGFloat = 3
        for item in Self.items {
            let b = UIButton(type: .custom)
            let accent = item.action == "done"
            b.setImage(UIImage.lucide(item.icon, size: 16, color: accent ? p.accent : p.text2), for: .normal)
            b.layer.cornerRadius = 6
            b.accessibilityLabel = item.label
            b.frame = CGRect(x: x, y: 3, width: 30, height: 30)
            let action = item.action
            b.addAction(UIAction { [weak self] _ in self?.onAction?(action) }, for: .touchUpInside)
            addSubview(b)
            x += 31
        }
        barSize = CGSize(width: x + 2, height: 36)
        bounds = CGRect(origin: .zero, size: barSize)
    }

    /// Centred at the foot of the visible part of the page (`visible` in the scroll view's content coordinates).
    func place(in visible: CGRect) {
        frame = CGRect(x: visible.midX - barSize.width / 2, y: visible.maxY - barSize.height - 16, width: barSize.width, height: barSize.height)
    }
}
