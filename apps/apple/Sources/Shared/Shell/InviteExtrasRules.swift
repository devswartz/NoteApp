/// The Teams and notebooks of an invite (the web's MembersPanel.tsx): when the pickers show, their words, and what a pick
/// does. Pure, so the unit tests compile it on its own.
enum InviteExtrasRules {
    /// A notebook to give on joining, with the access: "view", "edit" or "manage".
    struct Give: Equatable {
        let id: String
        var role: String
    }

    static let teamsTitle = "Add to Teams"
    static let notebooksTitle = "Give notebooks"
    static let notebooksHeading = "Notebooks you manage"
    /// The access a picked notebook starts with.
    static let defaultRole = "edit"
    static let roles = ["view", "edit", "manage"]

    /// The row of pickers shows when there is a Team to join or a notebook to give.
    static func offered(teams: Int, notebooks: Int) -> Bool { teams > 0 || notebooks > 0 }

    static func teamsLabel(_ picked: Int) -> String { picked > 0 ? "Teams (\(picked))" : teamsTitle }
    static func notebooksLabel(_ picked: Int) -> String { picked > 0 ? "Notebooks (\(picked))" : notebooksTitle }

    static func roleLabel(_ role: String) -> String {
        switch role {
        case "view": return "View"
        case "manage": return "Manage"
        default: return "Edit"
        }
    }

    /// Picking a Team again takes it off; a new pick goes last.
    static func toggleTeam(_ picked: [String], _ id: String) -> [String] {
        picked.contains(id) ? picked.filter { $0 != id } : picked + [id]
    }

    /// Picking a notebook again takes it off; a new pick goes last, with Edit.
    static func toggleNotebook(_ picked: [Give], _ id: String) -> [Give] {
        picked.contains { $0.id == id } ? picked.filter { $0.id != id } : picked + [Give(id: id, role: defaultRole)]
    }

    static func setRole(_ picked: [Give], _ id: String, _ role: String) -> [Give] {
        picked.map { $0.id == id ? Give(id: id, role: role) : $0 }
    }

    /// The chip's words: the name, or "Team" / "Notebook" when it is no longer in the list.
    static func teamChip(_ name: String?) -> String { name ?? "Team" }
    static func notebookChip(_ name: String?) -> String { name ?? "Notebook" }

    static func removeTeamLabel(_ name: String?) -> String { "Don’t add to \(name ?? "team")" }
    static func removeNotebookLabel(_ name: String?) -> String { "Don’t give \(name ?? "notebook")" }
    static func accessLabel(_ name: String?) -> String { "Access to \(name ?? "notebook")" }
}
