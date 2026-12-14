import CoreGraphics
import Foundation
import NotiveloCore

/// Floating pictures (docs/design/images.md, phase B; the web's src/editor/pictureBox.ts): the rules both canvases share.
///
/// A picture box is a box that is not wide whose top-level blocks are one image and otherwise empty paragraphs (core's
/// `pictureBoxIds()`). The canvases draw it without a frame, as wide as its picture (laid out at `layoutWidth` so the picture
/// keeps its own width; the stored `w` is only for older apps), the picture's top-left at the box's (x, y). Every move of a
/// picture is core's `moveImage` (one page-undo step): dragging it, the menus' "Float on Page" and "Put Back in Text".
enum PictureMoves {
    /// The text width a picture box is laid out at: wide enough for any picture (`BoxRender` draws an image at its own width,
    /// at most the width there is); the canvas cuts the box down to the picture.
    static let layoutWidth: CGFloat = 2400

    /// A press on a picture becomes a drag past this many points (a press without a move selects the picture).
    static let dragSlop: CGFloat = 4

    /// Another box the picture could go back into: its rectangle (surface coordinates), z and whether it is the wide box.
    struct Candidate {
        let id: String
        let rect: CGRect
        let z: Double
        let wide: Bool
    }

    /// "Put Back in Text": the topmost other box whose rectangle holds the picture's top-left, else the page's wide box, else
    /// the nearest box. Nil when there is no other box.
    static func putBackTarget(_ topLeft: CGPoint, among boxes: [Candidate]) -> String? {
        if let hit = boxes.filter({ $0.rect.contains(topLeft) }).max(by: { $0.z < $1.z }) { return hit.id }
        if let wide = boxes.first(where: { $0.wide }) { return wide.id }
        return boxes.min { distance($0.rect, topLeft) < distance($1.rect, topLeft) }?.id
    }

    static func distance(_ r: CGRect, _ p: CGPoint) -> CGFloat {
        let dx = max(r.minX - p.x, 0, p.x - r.maxX)
        let dy = max(r.minY - p.y, 0, p.y - r.maxY)
        return (dx * dx + dy * dy).squareRoot()
    }

    /// Where a picture lands on the canvas: page coordinates from its top-left in the surface (the boxes' origin subtracted),
    /// and its drawn width.
    static func canvasTarget(_ picture: CGRect, origin: CGPoint) -> ImageTarget {
        .canvas(x: Double(max(picture.minX - origin.x, 0)), y: Double(max(picture.minY - origin.y, 0)), w: Double(picture.width.rounded()))
    }

    /// The top-level block index for view offset `offset` of a box's session (`after`: the index past that block); nil when
    /// the offset is in no block.
    static func blockIndex(_ editor: BoxEditor?, offset: Int, after: Bool) -> UInt32? {
        guard let editor, offset >= 0 else { return nil }
        return editor.session.blockIndexAt(offset: UInt32(offset), after: after)
    }

    /// Move the picture that is top-level block `index` of box `from` to `to`, as one undo step of the page (core's
    /// `moveImage`). The host shows the page as it is afterwards and sets the undo buttons (`boxCall`); `done` gets a message
    /// to show when it was refused (main thread).
    static func move(_ host: PageEditHost, from: String, index: UInt32, to: ImageTarget, _ done: @escaping (String?) -> Void) {
        host.boxCall({ live in _ = try live.moveImage(fromBox: from, index: index, to: to) }) { error in
            done(error.map { LiveBoxGeometry.message($0) })
        }
    }
}
