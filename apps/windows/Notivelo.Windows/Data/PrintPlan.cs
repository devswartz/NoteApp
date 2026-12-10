using Notivelo.Windows.Text;

namespace Notivelo.Windows.Data;

/// <summary>Which pages a section or notebook print covers and its contents list (the web's print/contents.ts and printSection / printNotebook): a section's own pages
/// first, then each subsection's, in tree order; "Contents only" is titles in a hierarchy; locked pages print only while the locked notes are unlocked.</summary>
internal static class PrintPlan
{
    public static ContentsNode ContentsOf(Section s) => Node(s);

    public static ContentsNode ContentsOf(Notebook nb) =>
        new(ContentsKind.Notebook, nb.Id, nb.Name, null, nb.Sections.Select(Node).ToList());

    private static ContentsNode Node(Section s) =>
        new(ContentsKind.Section, s.Id, s.Name, null,
            s.Pages.Select(p => new ContentsNode(ContentsKind.Page, p.Id, p.Title, p.Emoji, Array.Empty<ContentsNode>())).Concat(s.Children.Select(Node)).ToList());

    public static List<string> PageIds(Section s, bool unlocked) => Collect(new[] { s }, unlocked);

    public static List<string> PageIds(Notebook nb, bool unlocked) => Collect(nb.Sections, unlocked);

    private static List<string> Collect(IEnumerable<Section> sections, bool unlocked)
    {
        var ids = new List<string>();
        void Walk(Section s)
        {
            ids.AddRange(s.Pages.Where(p => unlocked || !p.Locked).Select(p => p.Id));
            foreach (var c in s.Children) Walk(c);
        }
        foreach (var s in sections) Walk(s);
        return ids;
    }

    /// <summary>How many pages of the list are left out because they are locked.</summary>
    public static int LockedCount(IEnumerable<Section> sections)
    {
        var n = 0;
        void Walk(Section s) { n += s.Pages.Count(p => p.Locked); foreach (var c in s.Children) Walk(c); }
        foreach (var s in sections) Walk(s);
        return n;
    }

    /// <summary>The question the web asks of a section or notebook ("All pages" or "Contents only").</summary>
    public static string Question(bool notebook, string name) =>
        $"Print every page of “{name}”, or just a contents list of its {(notebook ? "sections" : "subsections")} and pages?";

    /// <summary>The nothing-to-print sentences.</summary>
    public static string NothingToPrint(bool notebook) => notebook ? "This notebook has no pages to print" : "This section has no pages to print";
}
