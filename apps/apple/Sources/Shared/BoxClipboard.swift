import Foundation
import NotiveloCore
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Copy, cut, paste, duplicate and delete of whole boxes (the web's `boxClipboard.ts`): the core builds and reads the clip
/// (`LivePage.boxesJson`, `pasteBoxes`, `duplicateBoxes`, `deleteBoxWithContent`); each call is one undo step of the page.
/// The clip goes on the system pasteboard under `type` (its JSON) with the boxes' plain text beside it for other apps.
/// As on the web, pasted and duplicated boxes get copies of their tasks (`Core.cloneTasksForPage`), except the first paste of
/// a cut, which moves them; deleting a box deletes its tasks to the Trash (audit #3, #4).
enum BoxClipboard {
    static let type = "com.notivelo.boxes"

    static func write(_ json: String) {
        var text = "", html = ""
        if let data = json.data(using: .utf8), let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            text = o["text"] as? String ?? ""
            html = o["html"] as? String ?? ""
        }
        // The boxes' HTML beside the plain text: lists, headings and tasks keep their shape in a box or another app (audit #27).
        #if canImport(UIKit)
        var item: [String: Any] = [type: Data(json.utf8), "public.utf8-plain-text": text]
        if !html.isEmpty { item["public.html"] = html }
        UIPasteboard.general.setItems([item])
        #else
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.declareTypes([NSPasteboard.PasteboardType(type), .string] + (html.isEmpty ? [] : [.html]), owner: nil)
        pb.setData(Data(json.utf8), forType: NSPasteboard.PasteboardType(type))
        pb.setString(text, forType: .string)
        if !html.isEmpty { pb.setString(html, forType: .html) }
        #endif
    }

    static func read() -> String? {
        #if canImport(UIKit)
        return UIPasteboard.general.data(forPasteboardType: type).flatMap { String(data: $0, encoding: .utf8) }
        #else
        return NSPasteboard.general.data(forType: NSPasteboard.PasteboardType(type)).flatMap { String(data: $0, encoding: .utf8) }
        #endif
    }

    static var canPaste: Bool {
        #if canImport(UIKit)
        return UIPasteboard.general.contains(pasteboardTypes: [type])
        #else
        return NSPasteboard.general.types?.contains(NSPasteboard.PasteboardType(type)) == true
        #endif
    }
}

/// The box actions on a live page. `done` runs on the main thread: nil on success, else what to tell the person.
enum BoxActions {
    static func copy(_ ids: [String], host: PageEditHost, _ done: @escaping (String?) -> Void) {
        var json = ""
        host.boxCall({ live in json = try live.boxesJson(boxIds: ids) }) { err in
            if err == nil { BoxClipboard.write(json) }
            done(err.map { _ in "Couldn’t copy" })
        }
    }

    /// The boxes go to the clipboard marked as a cut: their tasks stay the same tasks (the first paste moves them).
    static func cut(_ ids: [String], host: PageEditHost, _ done: @escaping (String?) -> Void) {
        var json = ""
        host.boxCall({ live in
            json = try live.boxesJson(boxIds: ids)
            for id in ids { try live.deleteBoxWithContent(id: id) }
        }) { err in
            if err == nil { BoxClipboard.write(boxClipSetCut(json: json, cut: true)) }
            done(err.map { _ in "Couldn’t cut" })
        }
    }

    /// Delete the boxes, then their tasks to the Trash (the web's `deleteTasksRemovedFromPage`): a box's tasks don't stay open
    /// in every task list with no line anywhere. `done` gets the problem (nil: deleted) and the tasks that were deleted, for
    /// the toast's Undo (`undoDelete`).
    static func delete(_ ids: [String], host: PageEditHost, _ done: @escaping (String?, [String]) -> Void) {
        var taskIds: [String] = []
        host.boxCall({ live in
            taskIds = boxClipTaskIds(json: (try? live.boxesJson(boxIds: ids)) ?? "")
            for id in ids { try live.deleteBoxWithContent(id: id) }
        }) { err in
            if err != nil { done("Couldn’t delete", []); return }
            trash(taskIds)
            done(nil, taskIds)
        }
    }

    /// The tasks of deleted boxes go to the Trash (subtasks go with their parent).
    static func trash(_ taskIds: [String]) {
        guard !taskIds.isEmpty, let session = MediaHub.shared.session else { return }
        let parentOf = Dictionary(session.tasks.map { ($0.id, $0.parentId) }, uniquingKeysWith: { a, _ in a })
        for id in taskIds {
            // A subtask whose parent is deleted too goes with it.
            var p = parentOf[id] ?? nil, under = false
            while let up = p { if taskIds.contains(up) { under = true; break }; p = parentOf[up] ?? nil }
            if !under { session.delete(taskId: id) }
        }
    }

    /// The "Box deleted" toast's Undo: the page's undo brings the box back with its lines, and its tasks come back from the
    /// Trash without placing their lines again.
    static func undoDelete(_ taskIds: [String]) {
        EditorFocus.shared.undo()
        guard !taskIds.isEmpty, let session = MediaHub.shared.session else { return }
        session.call({ $0.restoreTasksKeepLines(taskIds: taskIds) }) { _ in session.refreshTasks() }
    }

    /// The toast after a box delete, with Undo (the web's "Text box deleted" toast).
    static func sayDeleted(_ taskIds: [String], phone: Bool = false, fallback: ((String) -> Void)?) {
        let text = phone ? "Box deleted. Tap Undo to bring it back." : "Box deleted"
        if let shell = MediaHub.shared.shell {
            shell.say(text) { undoDelete(taskIds) }
        } else {
            fallback?(phone ? text : "Box deleted. Undo with Cmd-Z.")
        }
    }

    /// Copies of the clip's tasks for `pageId` (old id → new id), off the main thread; empty when there are none or the clip
    /// is a cut being pasted for the first time (its tasks move).
    private static func taskMap(for json: String, cut: Bool, _ done: @escaping ([String: String]) -> Void) {
        let ids = boxClipTaskIds(json: json)
        guard !cut, !ids.isEmpty, let session = MediaHub.shared.session, let pageId = MediaHub.shared.pageId else { done([:]); return }
        session.call({ $0.cloneTasksForPage(pageId: pageId, taskIds: ids) }) { result in
            if case let .success(map) = result {
                if !map.isEmpty { session.scheduleTaskRefresh() }
                done(map)
            } else {
                done([:])
            }
        }
    }

    /// Paste what `copy` or `cut` put on the pasteboard: the new boxes' ids, at (x, y) when given (page points), else nudged
    /// from where they were. Their tasks are new tasks, except on the first paste of a cut (then the clip becomes a copy).
    static func paste(host: PageEditHost, at point: CGPoint? = nil, _ done: @escaping ([String], String?) -> Void) {
        guard let json = BoxClipboard.read() else { done([], nil); return }
        let cut = boxClipIsCut(json: json)
        taskMap(for: json, cut: cut) { map in
            var ids: [String] = []
            host.boxCall({ live in
                ids = try live.pasteBoxes(json: json, atX: point.map { Double($0.x) }, atY: point.map { Double($0.y) }, taskMap: map)
            }) { err in
                // A cut moves once; pasting it again makes copies.
                if err == nil, cut { BoxClipboard.write(boxClipSetCut(json: json, cut: false)) }
                done(ids, err.map { _ in "Couldn’t paste" })
            }
        }
    }

    /// The boxes again, nudged, with copies of their tasks (the web's Duplicate).
    static func duplicate(_ ids: [String], host: PageEditHost, _ done: @escaping ([String], String?) -> Void) {
        var json = ""
        host.boxCall({ live in json = try live.boxesJson(boxIds: ids) }) { err in
            if err != nil { done([], "Couldn’t duplicate"); return }
            taskMap(for: json, cut: false) { map in
                var out: [String] = []
                host.boxCall({ live in out = try live.pasteBoxes(json: json, atX: nil, atY: nil, taskMap: map) }) { err in
                    done(out, err.map { _ in "Couldn’t duplicate" })
                }
            }
        }
    }
}
