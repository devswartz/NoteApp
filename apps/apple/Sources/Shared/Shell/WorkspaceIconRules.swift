import CoreGraphics

// The plain rules of the workspace icon tile and the workspace order menu (the web's src/components/WorkspaceIcon.tsx,
// WorkspaceIcon.css and src/pages/settings/Workspaces.tsx). No UI and no core here, so the unit tests cover it.

enum WorkspaceIconRules {
    /// The Lucide icon (Icons.xcassets, `lucide-<name>`) of a preset id; an id this build doesn't know draws the folder.
    static func glyph(preset: String) -> String {
        switch preset {
        case "home": return "house"
        case "briefcase": return "briefcase"
        case "church": return "church"
        case "school": return "school"
        case "team": return "users"
        case "heart": return "heart"
        case "star": return "star"
        default: return "folder"
        }
    }

    /// The tile's corner radius: 28 % of its edge.
    static func radius(_ size: CGFloat) -> CGFloat { size * 0.28 }
    /// The glyph is 62 % of the tile, an emoji 66 %.
    static func glyphSize(_ size: CGFloat, emoji: Bool) -> CGFloat { (size * (emoji ? 0.66 : 0.62)).rounded() }
    /// How much of the workspace colour the tile's background takes (the rest is the surface behind it).
    static func fillShare(emoji: Bool) -> Double { emoji ? 0.18 : 0.16 }
    /// How much of the workspace colour the tile's border takes.
    static let borderShare = 0.30

    /// "Move up" shows for every row but the first, and only when there is more than one workspace.
    static func canMoveUp(index: Int, count: Int) -> Bool { count > 1 && index > 0 && index < count }
    /// "Move down" shows for every row but the last, and only when there is more than one workspace.
    static func canMoveDown(index: Int, count: Int) -> Bool { count > 1 && index >= 0 && index < count - 1 }
}
