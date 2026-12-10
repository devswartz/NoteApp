import XCTest

/// `TokenWriter` (compiled into this bundle on its own: no app host, no keychain): a rotated refresh token is stored before
/// `rotated` returns, and a late catch-up never writes an older token back over it.
final class TokenWriterTests: XCTestCase {
    private final class Box: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [String] = []
        func add(_ s: String) { lock.lock(); items.append(s); lock.unlock() }
        var all: [String] { lock.lock(); defer { lock.unlock() }; return items }
    }

    func testRotationIsStoredBeforeItReturns() {
        let box = Box()
        let w = TokenWriter(write: { box.add($0) }, delete: { box.add("<deleted>") })
        w.rotated("ref1")
        XCTAssertEqual(box.all, ["ref1"])
        w.rotated("ref2")
        XCTAssertEqual(box.all.last, "ref2")
    }

    func testALateCatchUpNeverOverwritesARotatedToken() {
        let box = Box()
        let w = TokenWriter(write: { box.add($0) }, delete: {})
        w.save("ref0")      // before the core said anything: stored
        w.flush()
        w.rotated("ref1")   // a live page rotated it
        w.save("ref0")      // the app's catch-up with the token it read before that
        w.flush()
        XCTAssertEqual(box.all, ["ref0", "ref1"])
    }

    func testForgetDeletesAndStopEndsWrites() {
        let box = Box()
        let w = TokenWriter(write: { box.add($0) }, delete: { box.add("<deleted>") })
        w.rotated("ref1")
        w.forget()
        w.flush()
        XCTAssertEqual(box.all.last, "<deleted>")
        w.stop()
        w.rotated("ref2")
        w.save("ref3")
        w.flush()
        XCTAssertEqual(box.all, ["ref1", "<deleted>"])
    }

    func testRotationsFromManyThreadsAreAllStoredInTheirOrder() {
        let box = Box()
        let w = TokenWriter(write: { box.add($0) }, delete: {})
        let lock = NSLock()   // the core's refresh lock: one rotation at a time
        DispatchQueue.concurrentPerform(iterations: 20) { _ in
            lock.lock()
            let n = box.all.count + 1
            w.rotated("ref\(n)")
            lock.unlock()
        }
        XCTAssertEqual(box.all, (1...20).map { "ref\($0)" })
    }
}
