// BDD runtime for Mac and iPad (docs/testing/bdd.md, section 9). The generated tests (BddTests/Generated/*.swift, made by
// scripts/bdd/gen.mjs --platform apple, never committed) call BddRuntime.run once per scenario with its steps as data.
// The status the generator worked out is already per Apple platform (#if os(macOS) in the generated file).
//
//   1. skip set ("pending: …" / "known-gap: …") -> XCTSkip with that message;
//   2. a step id missing from Steps.registry -> XCTSkip "pending: step "<id>" is not implemented on <mac|ipad>";
//   3. attempt 1 with a fresh BddWorld; on failure a screenshot attachment <feature>--<scenario>--1, then attempt 2;
//   4. attempt 2 passes -> passed, "<platform>\t<Feature> › <Scenario>" appended to $BDD_OUT/<platform>/flaky.txt;
//      attempt 2 fails -> the test fails with attempt 2's error;
//   5. the failure names the step: step 4 "<text>" (<id>): <error>.
//
// Compiled by the UI test targets NotiveloBddTests (iPad) and NotiveloMacBddTests (Mac), apps/apple/project.yml. The steps are
// in Steps.swift; the app's BDD mode (launch arguments, the sample data, the `bdd-page-state` readout) in
// Sources/Shared/Bdd/Bdd.swift.
import Foundation
import XCTest

struct BddFeature {
    let key: String
    let name: String
}

/// One scenario step: the vocabulary id, the step text (for messages) and its arguments.
struct BddStep {
    let id: String
    let text: String
    let args: [String]

    init(_ id: String, _ text: String, _ args: [String] = []) {
        self.id = id
        self.text = text
        self.args = args
    }
}

/// Per-scenario state: the app, its session (kept across "I restart the app") and the files the pickers return.
final class BddWorld {
    let feature: BddFeature
    let scenario: String
    let attempt: Int
    /// The app under test once `app.signed_in_sample` launched it.
    var app: XCUIApplication?
    /// `-bddSession`: this attempt's UserDefaults and store folder in the app.
    let session = UUID().uuidString
    /// `-bddPicks`: every `files.next_pick` argument of the scenario, in order (collected before launch).
    var picks: [String] = []
    /// The section opened last (`nav.open_section`), where "I create a new page" makes it.
    var section: String?
    /// Values noted by one step and checked by a later one (scroll position, widths …).
    var noted: [String: Any] = [:]
    /// Set by the driver once it has an app: a screenshot for the failure attachment.
    var screenshot: (() -> XCUIScreenshot)?
    /// Set by the driver: terminates the app and removes the scenario's session data.
    var close: (() -> Void)?

    init(feature: BddFeature, scenario: String, attempt: Int) {
        self.feature = feature
        self.scenario = scenario
        self.attempt = attempt
    }
}

struct BddStepFailure: Error, CustomStringConvertible {
    let description: String
}

enum BddRuntime {
    #if os(macOS)
    static let platform = "mac"
    #else
    static let platform = "ipad"
    #endif

    /// $BDD_OUT/<platform> (BDD_OUT from the test runner's environment, else the temporary directory).
    static var outDir: URL {
        let env = ProcessInfo.processInfo.environment["BDD_OUT"].flatMap { $0.isEmpty ? nil : $0 }
        let base = env.map { URL(fileURLWithPath: $0) }
            ?? URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("bdd-out")
        return base.appendingPathComponent(platform)
    }

    /// The skip message for a scenario before anything is launched, or nil to run it.
    static func skipReason(_ skip: String?, _ steps: [BddStep]) -> String? {
        if let skip { return skip }
        if let missing = steps.first(where: { Steps.registry[$0.id] == nil }) {
            return "pending: step \"\(missing.id)\" is not implemented on \(platform)"
        }
        return nil
    }

    static func run(_ test: XCTestCase, feature: BddFeature, scenario: String, skip: String?, steps: [BddStep]) throws {
        if let reason = skipReason(skip, steps) {
            // For summary.mjs, in case the JUnit conversion loses the skip message.
            append("skips.tsv", "\(feature.name) \u{203A} \(scenario)\t\(reason)")
            throw XCTSkip(reason)
        }
        guard let first = attempt(test, feature: feature, scenario: scenario, steps: steps, number: 1) else { return }
        guard let second = attempt(test, feature: feature, scenario: scenario, steps: steps, number: 2) else {
            append("flaky.txt", "\(platform)\t\(feature.name) \u{203A} \(scenario)")
            return
        }
        throw BddStepFailure(description: "\(second.description)\n(attempt 1: \(first.description))")
    }

    /// Runs the steps once with a fresh world; nil on success, else the failure.
    private static func attempt(_ test: XCTestCase, feature: BddFeature, scenario: String, steps: [BddStep], number: Int) -> BddStepFailure? {
        let world = BddWorld(feature: feature, scenario: scenario, attempt: number)
        world.picks = steps.filter { $0.id == "files.next_pick" }.compactMap(\.args.first)
        defer { world.close?() }
        for (i, step) in steps.enumerated() {
            do {
                guard let body = Steps.registry[step.id] else {
                    return BddStepFailure(description: "step \(i + 1) \"\(step.text)\" (\(step.id)): not implemented")
                }
                try body(world, step.args)
            } catch {
                if let shot = world.screenshot?() {
                    let attachment = XCTAttachment(screenshot: shot)
                    attachment.name = "\(safe(feature.key))--\(safe(scenario))--\(number)"
                    attachment.lifetime = .keepAlways
                    test.add(attachment)
                }
                return BddStepFailure(description: "step \(i + 1) \"\(step.text)\" (\(step.id)): \(error)")
            }
        }
        return nil
    }

    private static func append(_ file: String, _ line: String) {
        let dir = outDir
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(file)
        let data = Data((line + "\n").utf8)
        if let handle = try? FileHandle(forWritingTo: url) {
            handle.seekToEndOfFile()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: url)
        }
    }

    /// File-name-safe text: letters, digits and "-" only.
    static func safe(_ s: String) -> String {
        let mapped = s.lowercased().unicodeScalars.map { scalar -> Character in
            scalar.isASCII && CharacterSet.alphanumerics.contains(scalar) ? Character(scalar) : "-"
        }
        return String(mapped).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    }
}
