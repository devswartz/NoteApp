using Notivelo.Windows.Data;

namespace Notivelo.Windows.Text;

// left15: the XAML-free rules of the batch (the Section filter's rows; the others sit with the filter code). Unit tested in Left15RulesTests.

/// <summary>The rows of the Section filter popover (the web's FilterChips <c>sectionId</c> options): each notebook is a caption over its sections, nested the way the tree is.</summary>
internal static class SectionFilterRules
{
    public static IReadOnlyList<PopOption> Options(IEnumerable<Notebook> notebooks)
    {
        var rows = new List<PopOption>();
        foreach (var nb in notebooks)
        {
            if (nb.Sections.Count == 0) continue;
            rows.Add(new PopOption("notebook:" + nb.Id, nb.Name, Heading: true));
            void Walk(Section s, int depth, string path, string? parent)
            {
                var here = path + " › " + s.Name;
                rows.Add(new PopOption(s.Id, s.Name, Sub: here, Depth: depth, Id: "menu-section-" + s.Id, Parent: parent));
                foreach (var c in s.Children) Walk(c, depth + 1, here, s.Id);
            }
            foreach (var s in nb.Sections) Walk(s, 0, nb.Name, null);
        }
        return rows;
    }
}
