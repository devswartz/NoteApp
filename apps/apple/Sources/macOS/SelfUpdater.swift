import AppKit
import CryptoKit
import Foundation

// The Mac direct-download build's updater (PARITY row 258): the same feed and key the Tauri app uses today. Checks `latest.json` that
// desktop.yml publishes to the GitHub release, asks "Install it and restart now?", downloads the `.app.tar.gz` for this Mac's platform
// key, checks the minisign signature (the Tauri updater key, public half embedded below), unpacks it, checks it is Notivelo signed by
// the same Developer ID team as the running app, swaps the app in place and opens the new one. Sparkle can't read this feed (it wants
// an appcast and its own EdDSA signatures), so this is a small updater of our own.
//
// It is inactive in the App Store and TestFlight builds (they have a store receipt and update through the store; `StoreVersion`
// shows a banner there), in preview/look runs, and in a build that is not signed by a team (a development build).
// App Store release builds (apple-release.yml compiles with APP_STORE) leave this file out entirely: App Review guideline 2.4.5
// does not allow an own update mechanism in a Mac App Store app, even an inactive one.
#if !APP_STORE

// MARK: Blake2b

/// BLAKE2b-512, unkeyed (RFC 7693). The minisign "ED" signature is made over this hash of the file.
enum Blake2b {
    private static let iv: [UInt64] = [
        0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
        0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
    ]
    private static let sigma: [[Int]] = [
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
        [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
        [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
        [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
        [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
        [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
        [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
        [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
        [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
    ]

    private static func rotr(_ x: UInt64, _ n: UInt64) -> UInt64 { (x >> n) | (x << (64 - n)) }

    private static func compress(_ h: inout [UInt64], _ block: UnsafeRawBufferPointer, _ t: UInt64, last: Bool) {
        var m = [UInt64](repeating: 0, count: 16)
        for i in 0..<16 { m[i] = UInt64(littleEndian: block.loadUnaligned(fromByteOffset: i * 8, as: UInt64.self)) }
        var v = h + iv
        v[12] ^= t
        if last { v[14] = ~v[14] }
        func g(_ a: Int, _ b: Int, _ c: Int, _ d: Int, _ x: UInt64, _ y: UInt64) {
            v[a] = v[a] &+ v[b] &+ x
            v[d] = Blake2b.rotr(v[d] ^ v[a], 32)
            v[c] = v[c] &+ v[d]
            v[b] = Blake2b.rotr(v[b] ^ v[c], 24)
            v[a] = v[a] &+ v[b] &+ y
            v[d] = Blake2b.rotr(v[d] ^ v[a], 16)
            v[c] = v[c] &+ v[d]
            v[b] = Blake2b.rotr(v[b] ^ v[c], 63)
        }
        for round in 0..<12 {
            let s = sigma[round % 10]
            g(0, 4, 8, 12, m[s[0]], m[s[1]])
            g(1, 5, 9, 13, m[s[2]], m[s[3]])
            g(2, 6, 10, 14, m[s[4]], m[s[5]])
            g(3, 7, 11, 15, m[s[6]], m[s[7]])
            g(0, 5, 10, 15, m[s[8]], m[s[9]])
            g(1, 6, 11, 12, m[s[10]], m[s[11]])
            g(2, 7, 8, 13, m[s[12]], m[s[13]])
            g(3, 4, 9, 14, m[s[14]], m[s[15]])
        }
        for i in 0..<8 { h[i] ^= v[i] ^ v[i + 8] }
    }

    /// The 64-byte digest of `data`.
    static func hash(_ data: Data) -> Data {
        var h = iv
        h[0] ^= 0x0101_0040 // digest length 64, no key, fanout 1, depth 1
        let count = data.count
        data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            var offset = 0
            // Every block but the last (the last is flagged, and may be full).
            while count - offset > 128 {
                compress(&h, UnsafeRawBufferPointer(rebasing: bytes[offset..<(offset + 128)]), UInt64(offset + 128), last: false)
                offset += 128
            }
            var tail = [UInt8](repeating: 0, count: 128)
            for i in 0..<(count - offset) { tail[i] = bytes[offset + i] }
            tail.withUnsafeBytes { compress(&h, $0, UInt64(count), last: true) }
        }
        var out = Data()
        for word in h { withUnsafeBytes(of: word.littleEndian) { out.append(contentsOf: $0) } }
        return out
    }

    /// The known answer for "abc" (RFC 7693 appendix A): a build whose hash is wrong refuses to verify anything.
    static let selfTestPasses: Bool = {
        let expected = "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923"
        return hash(Data("abc".utf8)).map { String(format: "%02x", $0) }.joined() == expected
    }()
}

// MARK: Minisign

/// Checks a Tauri updater signature: the `signature` of a `latest.json` platform entry is the base64 of a minisign `.sig` file
/// (an untrusted comment line, the base64 signature, a trusted comment line, the base64 signature of the comment).
enum Minisign {
    /// `TAURI_UPDATER_PUBKEY` (the repository variable; base64 of `noteapp.key.pub`). Public by design.
    static let publicKey = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDJDMENBMjc0RkFGMjIwNDUKUldSRklQTDZkS0lNTE1pVFdVK05mdmRqM05LMHVXRmxoNU83ZU4vWXYwNEVEMjhkMndrWGZycXAK"

    enum Failure: Error { case malformed, wrongKey, badSignature }

    private static func lines(ofBase64 text: String) -> [String]? {
        guard let raw = Data(base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let file = String(data: raw, encoding: .utf8) else { return nil }
        return file.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    }

    /// Returns when `data` carries a valid signature from `key` (default: the embedded one); throws why not.
    /// Returns the signed trusted comment (timestamp, file name, version).
    @discardableResult
    static func verify(_ data: Data, signature: String, key: String = publicKey) throws -> String {
        guard Blake2b.selfTestPasses else { throw Failure.malformed }
        guard let keyLines = lines(ofBase64: key), keyLines.count >= 2, let keyBytes = Data(base64Encoded: keyLines[1]),
              keyBytes.count == 42, String(decoding: keyBytes.prefix(2), as: UTF8.self) == "Ed",
              let sigLines = lines(ofBase64: signature), sigLines.count >= 4, let sigBytes = Data(base64Encoded: sigLines[1]),
              sigBytes.count == 74, let global = Data(base64Encoded: sigLines[3]), global.count == 64,
              sigLines[2].hasPrefix("trusted comment: ") else { throw Failure.malformed }
        guard Data(keyBytes[2..<10]) == Data(sigBytes[2..<10]) else { throw Failure.wrongKey }
        guard let publicKey = try? Curve25519.Signing.PublicKey(rawRepresentation: Data(keyBytes[10..<42])) else { throw Failure.malformed }
        let signed = Data(sigBytes[10..<74])
        let message: Data
        switch String(decoding: sigBytes.prefix(2), as: UTF8.self) {
        case "ED": message = Blake2b.hash(data) // pre-hashed (what the Tauri signer makes)
        case "Ed": message = data // legacy
        default: throw Failure.malformed
        }
        guard publicKey.isValidSignature(signed, for: message) else { throw Failure.badSignature }
        // The trusted comment (timestamp, file, version) is signed too: signature then comment.
        let comment = Data(sigLines[2].dropFirst("trusted comment: ".count).utf8)
        guard publicKey.isValidSignature(global, for: signed + comment) else { throw Failure.badSignature }
        return String(decoding: comment, as: UTF8.self)
    }
}

// MARK: Processes

/// Runs a tool (tar, codesign) and gives its status and output. Not main-actor bound, so it can run off the main thread.
enum UpdateProcess {
    static func runSync(_ exe: String, _ args: [String]) throws -> (status: Int32, output: String) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: exe)
        process.arguments = args
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        try process.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, String(decoding: data, as: UTF8.self))
    }

    static func run(_ exe: String, _ args: [String]) async throws -> (status: Int32, output: String) {
        try await Task.detached { try runSync(exe, args) }.value
    }

    /// The Developer ID team the running app is signed by, nil for a development build.
    static let teamID: String? = {
        guard let out = try? runSync("/usr/bin/codesign", ["-d", "--verbose=2", Bundle.main.bundleURL.path]).output else { return nil }
        for line in out.components(separatedBy: "\n") where line.hasPrefix("TeamIdentifier=") {
            let id = String(line.dropFirst("TeamIdentifier=".count))
            return id.count == 10 && id.allSatisfy { $0.isASCII && ($0.isNumber || $0.isUppercase) } ? id : nil
        }
        return nil
    }()
}

// MARK: Updater

@MainActor
final class SelfUpdater {
    static let shared = SelfUpdater()
    static let feed = URL(string: "https://downloads.notiveloapp.com/latest/latest.json")!
    /// The feed's platform key for this Mac (the universal bundle is listed under both).
    #if arch(arm64)
    private static let platform = "darwin-aarch64"
    #else
    private static let platform = "darwin-x86_64"
    #endif
    private static let maxBytes = 600_000_000

    private var busy = false

    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    private struct Feed: Decodable {
        struct Entry: Decodable {
            let signature: String
            let url: String
        }

        let version: String
        let platforms: [String: Entry]
    }

    private struct Offer {
        let version: String
        let url: URL
        let signature: String
    }

    /// The updater runs in this build: a direct download (no store receipt) that is not sandboxed (a sandboxed app cannot replace
    /// itself, so the App Sandbox build stays inert until main publishes an unsandboxed Developer ID build), not a preview or look run.
    /// Cheap: the signing team is read later, off the main thread (`check`).
    nonisolated static var active: Bool {
        ProcessInfo.processInfo.environment["APP_SANDBOX_CONTAINER_ID"] == nil
            && !StoreVersion.fromStore && LookData.state == nil && !UserDefaults.standard.bool(forKey: "previewSignedIn")
            && Bundle.main.bundleURL.pathExtension == "app"
    }

    private static var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    /// Look for an update; with `interactive` (the menu item) say when there is none or when it can't be checked.
    func check(interactive: Bool) async {
        guard !busy else { return }
        let team = Self.active ? await Task.detached { UpdateProcess.teamID }.value : nil
        guard team != nil else {
            if interactive { notify("Automatic updates aren’t set up for this build.") }
            return
        }
        busy = true
        defer { busy = false }
        var confirmed = false
        do {
            guard let found = try await fetchOffer() else {
                if interactive { notify("You’re up to date.") }
                return
            }
            guard ask("Version \(found.version) is available. Install it and restart now?") else { return }
            confirmed = true
            try await install(found)
        } catch {
            if interactive || confirmed {
                notify("Couldn’t \(confirmed ? "install the update" : "check for updates"): \(error.localizedDescription)")
            }
        }
    }

    // MARK: Feed

    private func fetchOffer() async throws -> Offer? {
        var request = URLRequest(url: Self.feed, timeoutInterval: 20)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure(message: "the update server didn’t answer") }
        let feed = try JSONDecoder().decode(Feed.self, from: data)
        guard feed.version.allSatisfy({ $0.isNumber || $0 == "." }), StoreVersion.isNewer(feed.version, than: Self.currentVersion),
              let entry = feed.platforms[Self.platform] else { return nil }
        // The archive comes from our download host (https://downloads.notiveloapp.com/releases/<tag>/, docs/DOWNLOADS.md), nowhere else; its signature is checked against the compiled key as before.
        guard let url = URL(string: entry.url), url.scheme == "https", url.host == "downloads.notiveloapp.com" else {
            throw Failure(message: "the update address isn’t trusted")
        }
        return Offer(version: feed.version, url: url, signature: entry.signature)
    }

    // MARK: Install

    private func install(_ offer: Offer) async throws {
        let fm = FileManager.default
        let work = fm.temporaryDirectory.appendingPathComponent("notivelo-update-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: work, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: work) }

        // 1. Download, and check the signature of the bytes before anything is unpacked.
        var request = URLRequest(url: offer.url, timeoutInterval: 120)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (file, response) = try await URLSession.shared.download(for: request)
        defer { try? fm.removeItem(at: file) }
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure(message: "the download failed") }
        let size = (try? fm.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0
        guard size > 0, size <= Self.maxBytes else { throw Failure(message: "the download has an unexpected size") }
        // Read into memory (not mapped, so the file can't change under the check); the hash and the copy run off the main thread.
        let archive = work.appendingPathComponent("update.tar.gz")
        let signature = offer.signature
        let offered = offer.version
        do {
            try await Task.detached {
                let bytes = try Data(contentsOf: file)
                let comment = try Minisign.verify(bytes, signature: signature)
                // Rollback guard: the signed comment must name the offered version (an old signed archive can not be replayed).
                guard comment.components(separatedBy: .whitespaces).contains("version:\(offered)") else { throw Minisign.Failure.badSignature }
                // 2. Unpack the verified bytes (written again into the private folder, so what is unpacked is what was checked).
                try bytes.write(to: archive)
            }.value
        } catch {
            throw Failure(message: "its signature doesn’t match, so it was not installed")
        }
        let out = work.appendingPathComponent("unpacked", isDirectory: true)
        try fm.createDirectory(at: out, withIntermediateDirectories: false)
        let tar = try await UpdateProcess.run("/usr/bin/tar", ["-xzf", archive.path, "-C", out.path])
        guard tar.status == 0 else { throw Failure(message: "the update couldn’t be unpacked") }
        let apps = try fm.contentsOfDirectory(atPath: out.path).filter { $0.hasSuffix(".app") }
        guard apps.count == 1 else { throw Failure(message: "the update has an unexpected shape") }

        // 3. Put it next to the running app (same volume, so the swap is one rename) and check that copy: Notivelo, signed by our team.
        let target = Bundle.main.bundleURL
        let parent = target.deletingLastPathComponent()
        guard fm.isWritableFile(atPath: parent.path) else {
            throw Failure(message: "Notivelo can’t change the folder it is in. Move it to Applications and try again.")
        }
        let staged = parent.appendingPathComponent(".Notivelo-update-\(UUID().uuidString).app", isDirectory: true)
        let unpacked = out.appendingPathComponent(apps[0])
        try await Task.detached { try FileManager.default.copyItem(at: unpacked, to: staged) }.value
        var swapped = false
        defer { if !swapped { try? fm.removeItem(at: staged) } }
        guard let team = UpdateProcess.teamID, let identifier = Bundle.main.bundleIdentifier,
              identifier.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }) else {
            throw Failure(message: "this build isn’t signed")
        }
        // Developer ID (the CA's marker OID 1.2.840.113635.100.6.2.6), our team, our identifier.
        let requirement = "anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(team)\" and certificate 1[field.1.2.840.113635.100.6.2.6]"
        let verdict = try await UpdateProcess.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R=\(requirement)", staged.path])
        guard verdict.status == 0 else { throw Failure(message: "the update isn’t signed by us, so it was not installed") }
        let info = NSDictionary(contentsOf: staged.appendingPathComponent("Contents/Info.plist"))
        let newVersion = info?["CFBundleShortVersionString"] as? String ?? "0"
        guard (info?["CFBundleIdentifier"] as? String) == Bundle.main.bundleIdentifier,
              newVersion == offer.version, StoreVersion.isNewer(newVersion, than: Self.currentVersion) else {
            throw Failure(message: "the update isn’t the newer Notivelo that was offered")
        }

        // 4. Swap, then open the new app once this one has quit.
        _ = try fm.replaceItemAt(target, withItemAt: staged)
        swapped = true
        let opener = Process()
        opener.executableURL = URL(fileURLWithPath: "/bin/sh")
        opener.arguments = ["-c", "while kill -0 \"$2\" 2>/dev/null; do sleep 0.2; done; /usr/bin/open \"$1\"", "sh", target.path,
                            String(ProcessInfo.processInfo.processIdentifier)]
        // The app is already replaced: if the helper can't start, the new version simply opens the next time.
        try? opener.run()
        NSApp.terminate(nil)
    }

    // MARK: Dialogs

    private func ask(_ text: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = "Update available"
        alert.informativeText = text
        alert.addButton(withTitle: "Install and restart")
        alert.addButton(withTitle: "Not now")
        return alert.runModal() == .alertFirstButtonReturn
    }

    private func notify(_ text: String) {
        let alert = NSAlert()
        alert.messageText = text
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }
}
#endif
