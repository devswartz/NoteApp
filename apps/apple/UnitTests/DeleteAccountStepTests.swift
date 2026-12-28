import XCTest

/// "Delete account" for an account on the shared login (`DeleteAccountStep`, compiled into this bundle on its own): the
/// server's address is opened as it is, only when it is https, and a shared account never gets the password form.
final class DeleteAccountStepTests: XCTestCase {
    private let page = "https://id.example.test/account/delete?app=notivelo&return_to=https%3A%2F%2Fapp.example.test%2F"

    func testAnOlderServerOrAPasswordAccountKeepsThePasswordForm() {
        XCTAssertEqual(DeleteAccountStep.from(confirm: nil, url: nil), .password)
        XCTAssertEqual(DeleteAccountStep.from(confirm: "password", url: nil), .password)
        XCTAssertEqual(DeleteAccountStep.from(confirm: "reauth", url: page), .password)
        XCTAssertFalse(DeleteAccountStep.password.isShared)
    }

    func testASharedAccountOpensTheServersAddressUnchanged() {
        let step = DeleteAccountStep.from(confirm: "shared", url: page)
        guard case let .shared(url) = step else { return XCTFail("expected the shared page, got \(step)") }
        XCTAssertEqual(url.absoluteString, page)
        XCTAssertTrue(step.isShared)
    }

    func testASharedAccountWithoutAUsableAddressNeverFallsBackToThePassword() {
        for bad in [nil, "", "http://id.example.test/account/delete", "notivelo://account/delete", "/account/delete", "https://"] as [String?] {
            let step = DeleteAccountStep.from(confirm: "shared", url: bad)
            XCTAssertEqual(step, .sharedUnavailable, "\(bad ?? "nil")")
            XCTAssertTrue(step.isShared)
        }
    }
}
