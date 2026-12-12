import NotiveloCore
import SwiftUI

// "Print selection" (src/print/print.ts `printWithChoice` / `printSelection`): Print with text or lines selected asks
// "Print the selected text or the whole page?". The selection is what a copy would put on the pasteboard (HTML), printed on
// white paper under the page's title: `PagePrinter.printSelection` on each platform.

/// The question: the selection, or the whole page.
struct PrintSelectionCard: View {
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        DialogCard(title: "Print", description: "Print the selected text or the whole page?",
                   width: width, close: { shell.sheet = nil }, hasBody: false) {
            EmptyView()
        } foot: {
            DialogButton(title: "Whole page") { shell.printAfterChoice(selection: false, session) }
            DialogButton(title: "Print selection", style: .primary) { shell.printAfterChoice(selection: true, session) }
        }
    }
}

extension Shell {
    func printAfterChoice(selection: Bool, _ session: SessionModel) {
        sheet = nil
        let picked = selectionToPrint
        selectionToPrint = nil
        let title = openLive?.snapshot?.title ?? ""
        if selection, let picked {
            if !PagePrinter.printSelection(title: title, html: picked.html, text: picked.text) { say("There is nothing to print yet.") }
        } else if !PagePrinter.print(title: title, colour: false) {
            say("There is nothing to print yet.")
        }
    }
}

enum SelectionMarkup {
    /// A small HTML page: the title, then the selection (its HTML, or its text as paragraphs when it has none), in black on white.
    static func page(title: String, html: String, text: String) -> String {
        func escape(_ s: String) -> String {
            s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
        }
        let body = html.isEmpty
            ? text.split(separator: "\n", omittingEmptySubsequences: false).map { "<p>\(escape(String($0)))</p>" }.joined()
            : html
        let name = title.isEmpty ? "Untitled" : title
        return """
        <html><head><meta charset="utf-8"><style>
        body { font-family: Helvetica Neue, Helvetica, Arial, sans-serif; font-size: 13pt; color: #000; background: #fff; line-height: 1.45; }
        h1 { font-size: 22pt; font-weight: 700; margin: 0 0 12pt 0; }
        </style></head><body><h1>\(escape(name))</h1>\(body)</body></html>
        """
    }
}
