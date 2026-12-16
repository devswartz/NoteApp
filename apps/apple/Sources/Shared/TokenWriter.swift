import Foundation

/// Keeps the sign-in's refresh token in secure storage as the core rotates it (offline audit §3, final-release plan R3).
///
/// The server rotates the refresh token on every refresh and revokes the whole sign-in when an old one is used again after 60 s.
/// So the newest token must be stored before anything can use the new session, and an older one must never be written back:
/// - `rotated` (the core's `TokenListener`) writes synchronously. The core calls it before it installs the new session and
///   holds its refresh lock meanwhile, so when it returns the token is stored, and rotations arrive one at a time, newest last.
/// - While the core has told it a token it is the only source: `save` (the app's catch-up with a token read after a call) is
///   ignored then, since a live page may have rotated the token again in between.
/// - `forget` deletes (the server rejected the sign-in); `stop` ends all writes (the core is being replaced).
/// Plain closures for the storage, so the unit tests run it without a keychain or the core (no app host).
final class TokenWriter: @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.devswartz.notivelo.keychain", qos: .userInitiated)
    private let write: (String) -> Void
    private let delete: () -> Void
    private var written: String?
    private var heard = false
    private var stopped = false

    init(write: @escaping (String) -> Void, delete: @escaping () -> Void) {
        self.write = write
        self.delete = delete
    }

    /// The core rotated the token: store it now (returns once stored).
    func rotated(_ token: String) {
        queue.sync {
            heard = true
            store(token)
        }
    }

    /// A token the app read from the core: stored only if the core hasn't told one since this writer started (or forgot).
    func save(_ token: String) {
        queue.async {
            guard !self.heard else { return }
            self.store(token)
        }
    }

    func forget() {
        queue.async {
            self.written = nil
            self.heard = false
            self.delete()
        }
    }

    func stop() {
        queue.async { self.stopped = true }
    }

    /// Waits until earlier `save`/`forget`/`stop` calls are done (tests).
    func flush() {
        queue.sync {}
    }

    /// On `queue`.
    private func store(_ token: String) {
        guard !stopped, !token.isEmpty, token != written else { return }
        write(token)
        written = token
    }
}
