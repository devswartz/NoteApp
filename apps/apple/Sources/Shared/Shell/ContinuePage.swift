/// The phone notebook screen's "Continue" row (and "last page" for Settings → Opening): the page last open in a notebook,
/// unless it has been deleted or moved to another notebook. Pure, so the unit tests compile it on its own.
enum ContinuePage {
    static func pageId(last: String?, notebook: String, pageSection: (String) -> String?,
                       sectionNotebook: (String) -> String?) -> String? {
        guard let last, let section = pageSection(last), sectionNotebook(section) == notebook else { return nil }
        return last
    }
}
