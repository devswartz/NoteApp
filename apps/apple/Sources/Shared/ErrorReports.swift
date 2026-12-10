import Foundation
import MetricKit
import NotiveloCore

/// Error reporting (src/lib/errorReporting.ts, `POST /client-errors`, which only logs): a Swift app has no uncaught-exception
/// hook worth trusting, so crashes come from MetricKit, which hands the diagnostics of the last run to the next launch.
/// Each crash is kept on the device and sent through the core's `reportClientError` once someone is signed in (the server
/// also takes it signed out, but the core needs a session to make the call). Nothing is sent from preview mode, nothing
/// personal is in the report (exception type, signal, reason and the call-stack tree), and at most five are kept.
final class ErrorReports: NSObject, MXMetricManagerSubscriber {
    static let shared = ErrorReports()
    private static let key = "pendingErrorReports"
    private static let limit = 5

    /// Subscribe at launch, so the system can deliver what it kept.
    func start() { MXMetricManager.shared.add(self) }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        var found: [[String: String]] = []
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                var parts: [String] = ["Crash"]
                if let type = crash.exceptionType { parts.append("exception \(type)") }
                if let signal = crash.signal { parts.append("signal \(signal)") }
                if let reason = crash.terminationReason, !reason.isEmpty { parts.append(reason) }
                let tree = String(data: crash.callStackTree.jsonRepresentation(), encoding: .utf8) ?? ""
                found.append(["message": parts.joined(separator: ", "), "stack": String(tree.prefix(4000))])
            }
        }
        guard !found.isEmpty else { return }
        DispatchQueue.main.async {
            let kept = Self.pending() + found
            UserDefaults.standard.set(Array(kept.suffix(Self.limit)), forKey: Self.key)
            NotificationCenter.default.post(name: .errorReportsPending, object: nil)
        }
    }

    private static func pending() -> [[String: String]] {
        UserDefaults.standard.array(forKey: key) as? [[String: String]] ?? []
    }

    /// Send what is kept (once signed in); a report is dropped after the server answers, kept when the network was down.
    @MainActor func flush(_ session: SessionModel) {
        let list = Self.pending()
        guard !list.isEmpty, !session.preview, session.phase == .signedIn, !session.offlineRestore else { return }
        UserDefaults.standard.removeObject(forKey: Self.key)
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        #if os(iOS)
        let agent = "Notivelo native iOS"
        #else
        let agent = "Notivelo native macOS"
        #endif
        for report in list {
            session.call({ try $0.reportClientError(kind: "error", message: report["message"] ?? "Crash", stack: report["stack"],
                                                    source: "metrickit", version: version, userAgent: agent) }) { result in
                if case let .failure(e) = result, e is CancellationError || SettingsMessage.isOffline(e) {
                    UserDefaults.standard.set(Array((Self.pending() + [report]).suffix(Self.limit)), forKey: Self.key)
                }
            }
        }
    }
}

extension Notification.Name {
    /// MetricKit delivered a diagnostic after the shell appeared: send it now.
    static let errorReportsPending = Notification.Name("errorReportsPending")
}
