using Notivelo.Windows.Data;

namespace Notivelo.Windows.Text;

/// <summary>Settings › Opening › "When opening a notebook" (per device): the page it was last on (default), its overview, or its first page.</summary>
public enum NotebookOpening { LastPage, Overview, FirstPage }

/// <summary>Where the app reopens (the web's navState.ts / sidebarState.ts, kept per device in AppSettings): the last main area (Notes, Tasks, Calendar), the last Tasks
/// view, the last notebook and page, and the page last open in each notebook. No server prefs: everything here is local.</summary>
public static class OpeningRules
{
    public static NotebookOpening Parse(string? key) => key switch { "overview" => NotebookOpening.Overview, "first" => NotebookOpening.FirstPage, _ => NotebookOpening.LastPage };

    public static string Key(NotebookOpening o) => o switch { NotebookOpening.Overview => "overview", NotebookOpening.FirstPage => "first", _ => "last" };

    public static string Label(NotebookOpening o) => o switch
    {
        NotebookOpening.Overview => "Notebook overview",
        NotebookOpening.FirstPage => "First page",
        _ => "Last page I had open",
    };

    /// <summary>The main areas a relaunch may reopen (Settings is not one: it reopens the area it was opened from).</summary>
    public static readonly string[] Areas = { "notes", "tasks", "calendar" };

    /// <summary>A stored area key, or null when it is not one of <see cref="Areas"/>.</summary>
    public static string? Area(string? key) => key is not null && Areas.Contains(key) ? key : null;

    /// <summary>A stored Tasks view (Today, MyTasks, Upcoming, All, Team), else <paramref name="fallback"/>.</summary>
    public static TaskViewKind TaskView(string? key, TaskViewKind fallback) => Enum.TryParse<TaskViewKind>(key, out var v) && Enum.IsDefined(v) ? v : fallback;

    /// <summary>The notebook's pages in tree order (sections depth first, their pages before their subsections').</summary>
    public static IEnumerable<string> Pages(Notebook nb)
    {
        IEnumerable<string> Walk(Section s) => s.Pages.Select(p => p.Id).Concat(s.Children.SelectMany(Walk));
        return nb.Sections.SelectMany(Walk);
    }

    public static string? FirstPage(Notebook nb) => Pages(nb).FirstOrDefault();

    /// <summary>The notebook holding the page (null: none of these).</summary>
    public static Notebook? NotebookOf(IEnumerable<Notebook> notebooks, string? pageId) =>
        pageId is null ? null : notebooks.FirstOrDefault(n => Pages(n).Contains(pageId));

    /// <summary>The page a notebook opens to (null: its overview). Last page: the one last open in it while it is still there, else its first page (the web's
    /// notebookTarget); First page: its first page; Overview: none. An empty notebook opens to its overview.</summary>
    public static string? Target(NotebookOpening how, Notebook nb, string? lastPage) => how switch
    {
        NotebookOpening.Overview => null,
        NotebookOpening.FirstPage => FirstPage(nb),
        _ => lastPage is not null && Pages(nb).Contains(lastPage) ? lastPage : FirstPage(nb),
    };
}
