import UIKit

/// The fallback of `PageScrollView.pdfData`: the views drawn one by one into the PDF context, so the text is drawn as text
/// (selectable, searchable) and not as the layer's bitmap. Used only when the layer render left the page's words out of the PDF.
/// The context is the PDF renderer's, in UIKit's coordinates (origin top left, y down), as the views' own drawing expects.
enum PDFPaint {
    static func tree(_ view: UIView, _ cg: CGContext) {
        guard !view.isHidden, view.alpha > 0.01, view.bounds.width > 0, view.bounds.height > 0 else { return }
        cg.saveGState()
        defer { cg.restoreGState() }
        // A view with a transform is left out (the canvas's own views have none); the fallback is only used when it keeps the words.
        guard view.transform.isIdentity else { return }
        cg.translateBy(x: view.frame.minX, y: view.frame.minY)
        if view.clipsToBounds { cg.clip(to: view.bounds) }
        if let background = view.backgroundColor, background.cgColor.alpha > 0 {
            background.setFill()
            cg.fill(view.bounds)
        }
        UIGraphicsPushContext(cg)
        if let box = view as? BoxTextView {
            box.draw(box.bounds)
        } else if let image = view as? UIImageView {
            image.image?.draw(in: image.bounds)
        } else if let label = view as? UILabel {
            label.drawText(in: label.bounds)
        } else if let field = view as? UITextView {
            let inset = field.textContainerInset
            let area = field.bounds.inset(by: inset).insetBy(dx: field.textContainer.lineFragmentPadding, dy: 0)
            field.attributedText?.draw(in: area)
        } else {
            view.draw(view.bounds)
        }
        UIGraphicsPopContext()
        // Subviews sit in the view's bounds coordinates.
        cg.translateBy(x: -view.bounds.minX, y: -view.bounds.minY)
        for sub in view.subviews { tree(sub, cg) }
    }
}
