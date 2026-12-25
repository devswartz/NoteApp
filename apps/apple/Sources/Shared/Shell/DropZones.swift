import CoreGraphics

/// Where on a row a drop lands (treeDnd.ts `where`).
enum DropPlace: Equatable {
    case before, inside, after
}

/// How a row splits a drop (treeDnd.ts): a section row has before / inside / after (top 30%, middle, bottom 30%), a
/// page row before / after (top and bottom half). Other targets take the whole drop as "inside".
enum DropZones {
    case whole, sectionRow, pageRow

    func place(_ y: CGFloat, height: CGFloat) -> DropPlace {
        guard height > 0 else { return .inside }
        switch self {
        case .whole: return .inside
        case .pageRow: return y < height / 2 ? .before : .after
        case .sectionRow: return y < height * 0.3 ? .before : (y > height * 0.7 ? .after : .inside)   // the web's bands
        }
    }

    /// The same for a touch drag (iPad, iPhone), which has the finger's point and the row's frame in one coordinate space.
    func place(at point: CGPoint, in frame: CGRect) -> DropPlace {
        place(point.y - frame.minY, height: frame.height)
    }

    /// The zones of the row a touch drag is over: a page over a page row goes before or after it, a section over a section
    /// row before, inside or after it; anything else (a page onto a section, a section onto the notebook) takes the whole row.
    static func touch(draggingPage: Bool, overPageRow: Bool) -> DropZones {
        if draggingPage { return overPageRow ? .pageRow : .whole }
        return overPageRow ? .whole : .sectionRow
    }
}
