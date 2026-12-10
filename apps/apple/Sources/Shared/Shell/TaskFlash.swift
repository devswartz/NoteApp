import CoreGraphics
import Foundation
import Observation

/// Going to a task's line from outside the page (the Tasks view's page chip, the task sheet's page chip, "From the note"),
/// as the web's `?task=<id>` deep link in `PageView.tsx`: once the page has drawn the line, it is scrolled to the middle
/// of the view and flashed (a yellow wash that fades, `.task-ref.flash` in styles.css). Works when the page was already
/// open and when it still has to load: the canvas is asked every 150 ms, up to 30 times, until it has the line laid out.
@Observable
final class TaskFlash {
    static let shared = TaskFlash()
    /// Posted to the open canvases with a `Request` as the object; a canvas that has the line scrolls to it and sets `rect`.
    static let revealNote = Notification.Name("TaskFlash.reveal")

    final class Request {
        let taskId: String
        /// The line's row in the canvas, once a canvas has found it (to tell whether the layout has settled).
        var rect: CGRect?
        init(taskId: String) { self.taskId = taskId }
    }

    /// The task line being flashed and how strong the wash is (0…1 of the web's 0.35 alpha); nil when none.
    private(set) var flashing: (id: String, level: CGFloat)?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var generation = 0

    /// Scroll the open page to `taskId`'s line and flash it, waiting for the page to load and lay out.
    func start(taskId: String) {
        timer?.invalidate()
        generation += 1
        flashing = nil
        let gen = generation
        var tries = 0
        var last: CGRect?
        var still = 0
        var found = false
        timer = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { [weak self] t in
            guard let self, gen == self.generation else { t.invalidate(); return }
            tries += 1
            let request = Request(taskId: taskId)
            NotificationCenter.default.post(name: Self.revealNote, object: request)
            if let rect = request.rect {
                if !found {
                    found = true
                    self.flash(taskId, gen)
                }
                // Keep centring while the page settles (images and boxes still laying out), as the web's settle loop.
                still = rect == last ? still + 1 : 0
                last = rect
                if still >= 2 || tries > 40 { t.invalidate() }
            } else if found || tries > 30 {
                t.invalidate()
            }
        }
    }

    /// The web's `flash 1.6s ease-out` (full wash for the first 40%, then fading out), in a few steps.
    private func flash(_ id: String, _ gen: Int) {
        flashing = (id, 1)
        for (delay, level) in [(0.65, 0.66), (0.95, 0.4), (1.25, 0.18), (1.6, 0.0)] as [(Double, CGFloat)] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, gen == self.generation else { return }
                self.flashing = level > 0 ? (id, level) : nil
            }
        }
    }
}

extension Shell {
    /// Open the page a task is on, scroll to the task's line and flash it.
    func open(page id: String, task taskId: String) {
        open(page: id)
        TaskFlash.shared.start(taskId: taskId)
    }
}
