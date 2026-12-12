// The Mac and iPad BDD step registry (docs/testing/bdd.md, sections 5 and 8): vocabulary step id -> code that drives the app.
// Empty in phase 1, so every scenario reports pending ("step "app.signed_in_sample" is not implemented on mac|ipad").
// The Apple driver (phase 2) fills it; use #if os(macOS) only where the input differs (click vs tap, right-click, hover).
import Foundation

enum Steps {
    static let registry: [String: @Sendable (BddWorld, [String]) throws -> Void] = [:]
}
