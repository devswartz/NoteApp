import CoreGraphics

/// The space beside a picture starts a new box there (docs/design/images.md, phase A; the web's src/editor/imageBeside.ts).
///
/// A picture is a block in a box's text, so the blank space to its right still belongs to the box (the page's main box spans
/// the whole page width): a click or tap there only ever put the caret after the picture. Now a click or tap well right of a
/// picture, more than `gap` page px past its right edge and level with it, makes a new box at that spot, its first line level
/// with the picture's top, as a click on empty canvas does (an empty box still goes away when it is left). Closer to the
/// picture the caret goes after it, as before. Mac: `MacCanvasView.besideImageClicked`; iPad: `PageScrollView.besideImageTapped`.
enum ImageBeside {
    /// Page px right of a picture that still put the caret after it; past this a click starts a box (docs/design/images.md).
    static let gap: CGFloat = 48

    /// Is `p` in the blank band beside `picture`: level with it, more than `gap` past its right edge, and left of `right` (the
    /// box's right edge)? All in one coordinate space.
    static func inBand(picture: CGRect, right: CGFloat, point p: CGPoint) -> Bool {
        p.y >= picture.minY && p.y <= picture.maxY && p.x > picture.maxX + gap && p.x <= right
    }

    /// A top-level image block's picture (not one in a list, quote or callout, which are drawn indented).
    static func isTopLevelImage(_ m: BoxMedia) -> Bool {
        m.kind == .image && m.x < 1 && m.size.width > 0
    }
}
