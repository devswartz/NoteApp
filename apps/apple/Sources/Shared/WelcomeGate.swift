import Foundation

/// The one-time "Welcome to the new Notivelo" sheet of 2.0 (docs/rewrite/final-release-plan.md §2): shown once the signed-in shell
/// first appears, never again after it is dismissed (Get started, the close button, a tap outside, or What's new).
/// Plain Foundation so the unit tests compile it (UnitTests/WelcomeGateTests.swift).
enum WelcomeGate {
    /// Kept in the app's own defaults (iPhone/iPad and Mac each keep their own).
    static let key = "welcome.v2.dismissed"
    /// "What's new": the user guide on the website.
    static let whatsNewURL = URL(string: "https://notiveloapp.com/guide/")!

    /// One window at a time: a second Mac window opened while the sheet is up does not show it too.
    private static var shownThisRun = false

    static func shouldShow(_ defaults: UserDefaults = .standard) -> Bool {
        !shownThisRun && !defaults.bool(forKey: key)
    }

    /// The sheet is on screen (once per run, even before it is dismissed).
    static func markShown() { shownThisRun = true }

    static func dismiss(_ defaults: UserDefaults = .standard) {
        shownThisRun = true
        defaults.set(true, forKey: key)
    }

    /// For the tests only.
    static func resetRun() { shownThisRun = false }
}
