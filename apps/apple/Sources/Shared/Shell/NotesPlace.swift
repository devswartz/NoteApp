// Which notebook the Notes route stands for in Back / Forward (`NavBack.swift`). Pure, so the unit tests compile it alone.

enum NotesPlace {
    /// The phone's Notes drills into `phoneNotebook` ("" is the list of all notebooks); the sidebar layouts show
    /// `notebookId`'s overview, whatever the phone layout drilled into earlier (an iPad window made wider, or a Back to a
    /// section, leaves `phoneNotebook` set).
    static func notebook(phoneLayout: Bool, phoneNotebook: String?, notebookId: String?) -> String {
        phoneLayout ? (phoneNotebook ?? "") : (notebookId ?? "")
    }
}
