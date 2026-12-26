import XCTest

/// A row dragged out of Favourites is not a page drag (`FavouriteDrag`, compiled into this bundle on its own).
final class FavouriteDragTests: XCTestCase {
    func testAFavouriteRowIsNotAPageDrag() {
        let payload = FavouriteDrag.payload("p1")
        XCTAssertEqual(payload, "favourite:p1")
        XCTAssertTrue(FavouriteDrag.isFavourite(payload))
        XCTAssertFalse(payload.hasPrefix("page:"))
        XCTAssertFalse(FavouriteDrag.isFavourite("page:p1"))
        XCTAssertFalse(FavouriteDrag.isFavourite("pages:p1,p2"))
    }

    func testOnlyTreeRowsMoveInTheTree() {
        XCTAssertFalse(FavouriteDrag.movesInTree(kind: "favourite"))
        XCTAssertTrue(FavouriteDrag.movesInTree(kind: "page"))
        XCTAssertTrue(FavouriteDrag.movesInTree(kind: "pages"))
        XCTAssertTrue(FavouriteDrag.movesInTree(kind: "section"))
    }
}
