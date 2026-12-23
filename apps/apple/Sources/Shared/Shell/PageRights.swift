import Foundation

/// Who may edit a page: the server's rule (`pageAccessUnlocked`, server/data/access/core.ts). A page in a notebook this person
/// can open goes by that notebook alone, so an edit share doesn't lift a View only notebook; only a page outside those goes by
/// its share. A page that is neither can't be edited.
enum PageRights {
    /// - inTree: the page is in one of this person's notebooks (a trashed page is in none).
    /// - notebookEditable: the notebook's workspace role isn't viewer and the notebook isn't View only.
    /// - shareCanEdit: the page share's right; nil when the page isn't shared with this person.
    static func canEdit(inTree: Bool, notebookEditable: Bool, shareCanEdit: Bool?) -> Bool {
        inTree ? notebookEditable : (shareCanEdit ?? false)
    }
}
