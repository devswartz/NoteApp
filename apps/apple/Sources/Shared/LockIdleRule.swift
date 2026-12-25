import Foundation

/// When unlocked locked pages lock again, as on the web (`src/lib/lockedNotes.ts`): only the person's own activity (keys, clicks,
/// touches, scrolling) keeps the unlock alive, with at most one keep-alive a minute, and after the idle time (5 minutes) with none
/// the pages lock. Pure (no UI), so the unit tests compile it on its own.
enum LockIdleRule {
    enum Step: Equatable { case wait, keepAlive, lock }

    static let keepAlive: TimeInterval = 60
    static let defaultIdle: TimeInterval = 5 * 60
    /// How often the watch looks (the web's 5 s timer).
    static let tick: TimeInterval = 5

    /// All times in seconds on one clock. `idle` 0 or less means the default.
    static func next(now: TimeInterval, lastActivity: TimeInterval, lastKeepAlive: TimeInterval, idle: TimeInterval = defaultIdle) -> Step {
        let idle = idle <= 0 ? defaultIdle : idle
        if now - lastActivity >= idle { return .lock }
        if lastActivity > lastKeepAlive, now - lastKeepAlive >= keepAlive { return .keepAlive }
        return .wait
    }
}
