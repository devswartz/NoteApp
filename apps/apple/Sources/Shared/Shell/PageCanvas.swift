import NotiveloCore
import SwiftUI

/// The page's canvas (title, sub-line, boxes) on the page's colour. iPad/iPhone: the native UIKit canvas. Mac: `MacPageCanvas`
/// (Sources/macOS), the TextKit 2 box canvas over the editor engine.
struct PageCanvas: View {
    let page: PageSnapshot
    let host: PageEditHost?
    let title: String
    let subline: String
    let palette: Palette
    var decor: [String: TaskDecor] = [:]
    var showAddIcon = false
    /// The page's icon (an emoji), and what a tap on the row above the title does (nil: it can't be changed).
    var icon: String?
    var onIcon: ((CGRect) -> Void)?
    /// (page id, title): the title is a text field when this is set.
    var onRename: ((String, String) -> Void)?
    var stacked = false
    var notify: ((String) -> Void)?
    /// A tap on a task's circle (task id); nil: the tasks on this page can't be ticked.
    var onTaskToggle: ((String) -> Void)?
    /// A tap on a task line's chip (flag, due date, assignee, checklist count, open); Add checklist is the canvas's own.
    var onTaskChip: ((String, BoxTaskChip.Kind, CGRect) -> Void)?
    /// The ⋯ chip of a task line (task id, the chip in window coordinates): the line menu.
    var onTaskMenu: ((String, CGRect) -> Void)?
    /// False: the person may only view the page (the web's `canEdit`): no typing, new, moved, resized or deleted boxes.
    var canEdit = true

    var body: some View {
        #if os(iOS)
        PageCanvasView(page: page, host: host, title: title, subline: subline, palette: palette,
                       decor: decor, showAddIcon: showAddIcon, icon: icon, onIcon: onIcon, onRename: onRename, stacked: stacked, notify: notify, onTaskToggle: onTaskToggle, onTaskChip: onTaskChip, onTaskMenu: onTaskMenu, canEdit: canEdit)
            .ignoresSafeArea(.container, edges: .bottom)
            .ignoresSafeArea(.keyboard)
        #else
        MacPageCanvas(page: page, host: host, title: title, subline: subline, palette: palette, decor: decor, canEditIcon: onIcon != nil,
                      showAddIcon: showAddIcon && onIcon == nil, icon: icon, onIcon: onIcon, onRename: onRename, notify: notify, onTaskToggle: onTaskToggle, onTaskChip: onTaskChip, onTaskMenu: onTaskMenu, canEdit: canEdit)
        #endif
    }
}
