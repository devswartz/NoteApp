import Foundation
import NotiveloCore
import SwiftUI

/// Admin stats (no web screen): the server's health and usage numbers from `/admin/stats`, in the settings card style.
/// Settings lists it only when `isServerAdmin()` answered true. Online only; Refresh reads them again.
struct AdminStatsSettings: View {
    @Environment(SessionModel.self) private var session
    @State private var stats: AdminStats?
    @State private var busy = false
    @State private var error: String?
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        VStack(alignment: .leading, spacing: 0) {
            header(p)
            if let error { SheetNote(text: error, danger: true).padding(.bottom, 12) }
            if let stats {
                cards(stats)
            } else if busy {
                Text("Loading…").font(.web(14)).foregroundStyle(p.textMuted.color)
            }
        }
        .onAppear { if stats == nil && !busy { load() } }
    }

    private func header(_ p: Palette) -> some View {
        HStack(alignment: .center, spacing: 16) {
            Text("Totals count from when the server last started.").font(.web(13)).foregroundStyle(p.textMuted.color)
                .frame(maxWidth: .infinity, alignment: .leading)
            refreshButton(p)
        }
        .padding(.bottom, 16)
    }

    private func refreshButton(_ p: Palette) -> some View {
        Button(action: load) {
            HStack(spacing: 6) {
                Icon("rotate-cw", 15, p.text.color)
                Text(busy ? "Loading…" : "Refresh").font(.web(14, 500)).foregroundStyle(p.text.color)
            }
            .padding(.horizontal, 12).frame(height: 32)
            .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .opacity(busy ? 0.5 : 1)
    }

    private func cards(_ s: AdminStats) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            AdminStatsCard(title: "Server", rows: Self.serverRows(s))
            AdminStatsCard(title: "Content", rows: Self.contentRows(s))
            AdminStatsCard(title: "Live", rows: Self.liveRows(s))
            AdminStatsCard(title: "Requests", rows: Self.requestRows(s))
        }
    }

    private func load() {
        busy = true
        session.call({ try $0.serverAdminStats() }) { result in
            busy = false
            switch result {
            case let .success(s):
                stats = s
                error = nil
            case let .failure(e):
                if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
            }
        }
    }

    // MARK: Rows

    private static func serverRows(_ s: AdminStats) -> [AdminStatsRow] {
        [
            AdminStatsRow("Version", s.version),
            AdminStatsRow("Uptime", uptime(s.uptimeSeconds)),
            AdminStatsRow("Memory in use", "\(count(s.memoryRssMb)) MB"),
            AdminStatsRow("Memory heap", "\(count(s.memoryHeapUsedMb)) MB"),
            AdminStatsRow("Database size", megabytes(s.dbBytes)),
        ]
    }

    private static func contentRows(_ s: AdminStats) -> [AdminStatsRow] {
        [
            AdminStatsRow("Users", count(s.users)),
            AdminStatsRow("Workspaces", count(s.workspaces)),
            AdminStatsRow("Notebooks", count(s.notebooks)),
            AdminStatsRow("Pages", count(s.pages)),
            AdminStatsRow("Open tasks", count(s.tasksOpen)),
            AdminStatsRow("Done tasks", count(s.tasksDone)),
            AdminStatsRow("Signed-in devices", count(s.activeSessions)),
        ]
    }

    private static func liveRows(_ s: AdminStats) -> [AdminStatsRow] {
        [
            AdminStatsRow("Open pages", count(s.collabOpenPages)),
            AdminStatsRow("Connections", count(s.collabConnections)),
            AdminStatsRow("Event users", count(s.eventUsers)),
            AdminStatsRow("Event sockets", count(s.eventSockets)),
            AdminStatsRow("Sync updates", "\(count(s.syncUpdates)) (\(megabytes(s.syncUpdateBytes)))"),
            AdminStatsRow("Saves", count(s.syncSaves)),
            AdminStatsRow("Slowest apply", millis(s.syncApplyMsMax)),
            AdminStatsRow("Slowest save", millis(s.syncSaveMsMax)),
            AdminStatsRow("Largest page", megabytes(s.syncDocBytesMax)),
        ]
    }

    private static func requestRows(_ s: AdminStats) -> [AdminStatsRow] {
        var rows = [
            AdminStatsRow("Since", since(s.requestsSince)),
            AdminStatsRow("Requests", count(s.requestsTotal)),
            AdminStatsRow("Health checks", count(s.healthChecks)),
        ]
        for c in s.requestsByStatus {
            rows.append(AdminStatsRow("Status \(c.status)", count(c.count)))
        }
        rows.append(AdminStatsRow("Latency p50", "\(count(s.latencyP50Ms)) ms"))
        rows.append(AdminStatsRow("Latency p95", "\(count(s.latencyP95Ms)) ms"))
        rows.append(AdminStatsRow("Latency p99", "\(count(s.latencyP99Ms)) ms"))
        rows.append(AdminStatsRow("Latency sample", "Last \(count(s.latencySamples)) requests"))
        return rows
    }

    // MARK: Formatting

    private static func count(_ n: UInt64) -> String {
        NumberFormatter.localizedString(from: NSNumber(value: n), number: .decimal)
    }

    private static func megabytes(_ bytes: UInt64) -> String {
        String(format: "%.1f MB", Double(bytes) / 1_000_000)
    }

    private static func millis(_ ms: Double) -> String {
        String(format: "%.1f ms", ms)
    }

    /// "3 d 4 h", "4 h 12 min" or "12 min".
    private static func uptime(_ seconds: UInt64) -> String {
        let days = seconds / 86_400
        let hours = (seconds % 86_400) / 3_600
        let minutes = (seconds % 3_600) / 60
        if days > 0 { return "\(days) d \(hours) h" }
        if hours > 0 { return "\(hours) h \(minutes) min" }
        return "\(minutes) min"
    }

    private static func since(_ iso: String) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let d = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return iso }
        let out = DateFormatter()
        out.dateStyle = .medium
        out.timeStyle = .short
        return out.string(from: d)
    }
}

/// One label and value of an Admin stats card.
struct AdminStatsRow {
    let label: String
    let value: String

    init(_ label: String, _ value: String) {
        self.label = label
        self.value = value
    }
}

/// A settings card of label and value rows, laid out like About's rows (label column, value beside it; stacked on phones).
private struct AdminStatsCard: View {
    let title: String
    let rows: [AdminStatsRow]
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    var body: some View {
        SettingsCard(title: title) {
            VStack(alignment: .leading, spacing: phone ? 10 : 8) {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    line(row)
                }
            }
        }
    }

    @ViewBuilder
    private func line(_ row: AdminStatsRow) -> some View {
        let p = theme.chrome
        if phone {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.label).font(.web(13.5)).foregroundStyle(p.textMuted.color)
                Text(row.value).font(.web(13.5, 500)).monospacedDigit().foregroundStyle(p.text.color)
            }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 16) {
                Text(row.label).font(.web(13.5)).foregroundStyle(p.textMuted.color).frame(width: 160, alignment: .leading)
                Text(row.value).font(.web(13.5, 500)).monospacedDigit().foregroundStyle(p.text.color)
            }
        }
    }
}
