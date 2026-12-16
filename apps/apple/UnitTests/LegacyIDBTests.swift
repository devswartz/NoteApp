import WebKit
import XCTest

/// The reader of the old app's page databases (`LegacyIDB`, compiled into this bundle on its own): page databases planted the way
/// y-indexeddb writes them (object store `updates`, auto-increment keys, Uint8Array rows) under the old origin
/// (`capacitor://localhost`, served by the same scheme handler) are listed, read back byte for byte and deleted. A
/// non-persistent data store, so nothing is left behind. Whether a device's real old storage is the same partition is a device
/// check (docs/rewrite/status/notes/offline-rescue.md).
@MainActor
final class LegacyIDBTests: XCTestCase {
    private func plant(_ idb: LegacyIDB, _ name: String, _ rows: [[UInt8]]) async {
        let ok = await idb.run("""
        const db = await new Promise((ok, fail) => {
          const r = indexedDB.open(name, 1);
          r.onupgradeneeded = () => { r.result.createObjectStore('updates', { autoIncrement: true }); r.result.createObjectStore('custom'); };
          r.onsuccess = () => ok(r.result);
          r.onerror = () => fail(r.error);
        });
        await new Promise((ok, fail) => {
          const t = db.transaction('updates', 'readwrite');
          for (const row of rows) t.objectStore('updates').add(new Uint8Array(row));
          t.oncomplete = () => ok();
          t.onerror = () => fail(t.error);
        });
        db.close();
        return true;
        """, ["name": name, "rows": rows.map { $0.map(Int.init) }]) as? Bool
        XCTAssertEqual(ok, true, "planted \(name)")
    }

    func testPageIdsComeFromTheDatabaseName() {
        XCTAssertEqual(LegacyIDB.pageId(database: "noteapp-page-abc-123"), "abc-123")
        XCTAssertNil(LegacyIDB.pageId(database: "noteapp-page-"))
        XCTAssertNil(LegacyIDB.pageId(database: "noteapp-cache"))
    }

    func testPlantedPageDatabasesAreReadAndDeleted() async {
        let idb = LegacyIDB(scheme: "capacitor", dataStore: .nonPersistent())
        let opened = await idb.open(timeout: 120)
        XCTAssertTrue(opened, "the page under capacitor://localhost loads")
        guard opened else { return }
        defer { idb.close() }
        let origin = await idb.run("return location.origin;") as? String
        XCTAssertEqual(origin, "capacitor://localhost")

        let big = (0..<70000).map { UInt8($0 % 251) }
        await plant(idb, "noteapp-page-p1", [[1, 2, 3], [0, 255, 7, 9]])
        await plant(idb, "noteapp-page-p2", [big])
        await plant(idb, "noteapp-cache", [[5]])

        let names = await idb.pageDatabases()
        XCTAssertEqual(Set(names), ["noteapp-page-p1", "noteapp-page-p2"], "only page databases")
        let p1 = await idb.updates("noteapp-page-p1")
        XCTAssertEqual(p1, [Data([1, 2, 3]), Data([0, 255, 7, 9])], "rows in order, byte for byte")
        let p2 = await idb.updates("noteapp-page-p2")
        XCTAssertEqual(p2, [Data(big)], "a large row survives the base64 trip")

        // A database that isn't there is not created by looking.
        let missing = await idb.updates("noteapp-page-nope")
        XCTAssertNil(missing)
        let afterLook = await idb.pageDatabases()
        XCTAssertFalse(afterLook.contains("noteapp-page-nope"))

        let deleted = await idb.delete("noteapp-page-p1")
        XCTAssertTrue(deleted)
        let left = await idb.pageDatabases()
        XCTAssertEqual(left, ["noteapp-page-p2"])
    }
}
