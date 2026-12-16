namespace Notivelo.Windows.Text;

/// <summary>left21: the print job's temporary HTML (<c>notivelo-print-*.html</c> in the temp folder; it holds the page's text and its pictures as data URIs). It is deleted when the next print starts, when
/// the app exits, and at launch when a crash left one behind.</summary>
public static class PrintTempRules
{
    public const string Prefix = "notivelo-print-";

    /// <summary>The oldest a file may be at launch before it is swept: a print dialog of another running copy (the test modes run side by side) is never that old.</summary>
    public static readonly TimeSpan MinAge = TimeSpan.FromMinutes(5);

    public static bool IsPrintTemp(string fileName) =>
        fileName.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase) && fileName.EndsWith(".html", StringComparison.OrdinalIgnoreCase);

    /// <summary>Whether a file in the temp folder is a stale print job to delete: ours by name, and not newer than <see cref="MinAge"/>.</summary>
    public static bool IsStale(string fileName, DateTime lastWriteUtc, DateTime nowUtc) => IsPrintTemp(fileName) && nowUtc - lastWriteUtc >= MinAge;
}
