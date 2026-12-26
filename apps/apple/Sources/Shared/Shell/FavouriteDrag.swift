import Foundation

/// What a row dragged out of FAVOURITES carries. It is not the page itself: dropped on the tree it moves nothing, it only
/// reorders Favourites (the web's treeDnd.ts, where a `favorite` drag is accepted by favourites alone).
enum FavouriteDrag {
    static let kind = "favourite"

    static func payload(_ pageId: String) -> String { kind + ":" + pageId }

    static func isFavourite(_ payload: String) -> Bool { payload.hasPrefix(kind + ":") }

    /// Whether a drag of `kind` may move a page or section in the tree when dropped on a tree row or a notebook.
    static func movesInTree(kind: String) -> Bool { kind != FavouriteDrag.kind }
}
