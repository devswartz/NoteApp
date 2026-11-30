import CoreText
import NotiveloCore
import SwiftUI

// Print on the Tasks ribbon (the web prints the task view as it is on screen): the groups and open tasks the list shows now,
// as a text PDF on US Letter sheets with 54 pt margins, given to the print sheet. The grouped lists (Today, My Tasks,
// Upcoming, All tasks) register what they show; Team and the Completed list are not printed.

enum TextPDF {
    /// The text on US Letter sheets, 54 pt margins, as many sheets as it takes.
    static func make(_ text: NSAttributedString) -> Data? {
        let out = NSMutableData()
        var media = CGRect(x: 0, y: 0, width: 612, height: 792)
        guard let consumer = CGDataConsumer(data: out as CFMutableData), let ctx = CGContext(consumer: consumer, mediaBox: &media, nil) else { return nil }
        let setter = CTFramesetterCreateWithAttributedString(text)
        let area = CGPath(rect: media.insetBy(dx: 54, dy: 54), transform: nil)
        var start = 0
        while start < text.length {
            ctx.beginPDFPage(nil)
            let frame = CTFramesetterCreateFrame(setter, CFRange(location: start, length: 0), area, nil)
            CTFrameDraw(frame, ctx)
            ctx.endPDFPage()
            let shown = CTFrameGetVisibleStringRange(frame).length
            if shown == 0 { break }
            start += shown
        }
        ctx.closePDF()
        return out as Data
    }
}

extension Shell {
    /// A grouped list tells the shell what it shows, for the ribbon's Print.
    func registerPrintable(_ blocks: [TaskBlock]) {
        printBlocks = blocks
        printRoute = route
    }

    /// The Tasks ribbon's Print: the open tasks of the list on screen.
    func printTasks(_ session: SessionModel) {
        if session.preview { notYet("Printing"); return }
        guard case let .tasks(list) = route, printRoute == route else {
            say("Open Today, My Tasks, Upcoming or All tasks to print.")
            return
        }
        let blocks = printBlocks.filter { !$0.tasks.isEmpty }
        guard !blocks.isEmpty else { say("There are no tasks to print."); return }
        guard let data = TaskPrint.pdf(title: list.title, blocks: blocks) else { say("There is nothing to print yet."); return }
        if !PagePrinter.printPDF(data, title: list.title) { say("There is nothing to print yet.") }
    }
}

enum TaskPrint {
    /// The title, then each group's heading with its count and its tasks (a ring, the title, the due date and priority).
    static func pdf(title: String, blocks: [TaskBlock]) -> Data? {
        let text = NSMutableAttributedString()
        let gray = CGColor(gray: 0.45, alpha: 1)
        func add(_ s: String, size: CGFloat, weight: Int, indent: CGFloat, after: CGFloat, muted: Bool = false) {
            let style = NSMutableParagraphStyle()
            style.firstLineHeadIndent = indent
            style.headIndent = indent + (indent > 0 ? 16 : 0)
            style.paragraphSpacing = after
            var attrs: [NSAttributedString.Key: Any] = [.font: WebType.ui(size, weight), .paragraphStyle: style]
            if muted { attrs[NSAttributedString.Key(kCTForegroundColorAttributeName as String)] = gray }
            text.append(NSAttributedString(string: s + "\n", attributes: attrs))
        }
        add(title, size: 24, weight: 700, indent: 0, after: 12)
        for block in blocks {
            if !block.title.isEmpty { add("\(block.title) (\(block.tasks.count))", size: 14, weight: 650, indent: 0, after: 6) }
            for t in block.tasks { add(line(t), size: 13, weight: 400, indent: 4, after: 5) }
            add("", size: 6, weight: 400, indent: 0, after: 4)
        }
        return TextPDF.make(text)
    }

    private static func line(_ t: CoreTask) -> String {
        var parts = [t.locked ? "Locked task" : t.title]
        if let due = Due.words(t.dueDate, time: t.dueTime) { parts.append(due) }
        if t.priority < 4 { parts.append("Priority \(t.priority)") }
        return "\u{25CB}  " + parts.joined(separator: "  ·  ")
    }
}
