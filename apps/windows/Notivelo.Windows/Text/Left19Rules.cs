using System.Text;

namespace Notivelo.Windows.Text;

/// <summary>left19: Import Markdown. What the web's importMarkdownFiles does around the core's <c>importMarkdownFile</c>: which file names are offered, the file text, when a file's
/// "# Title" names the page, where the new box goes and what the toast says.</summary>
internal static class MarkdownImportRules
{
    public static readonly string[] Extensions = { ".md", ".markdown", ".txt" };

    /// <summary>The file text: UTF-8, with a byte order mark dropped.</summary>
    public static string Decode(byte[] bytes)
    {
        var text = new UTF8Encoding(false).GetString(bytes);
        return text.Length > 0 && text[0] == '﻿' ? text[1..] : text;
    }

    /// <summary>The first picked file names a page that has no title (its "# Title" line then becomes the title); later files, and titled pages, keep a title as a heading.</summary>
    public static bool NamesPage(int index, string? currentTitle) => index == 0 && (string.IsNullOrWhiteSpace(currentTitle) || currentTitle.Trim() == "Untitled");

    /// <summary>Where the next box starts: 24 below the lowest box's bottom (the core cannot measure heights); 0 for an empty page (the core ignores it then).</summary>
    public static double NextY(IEnumerable<(double Top, double Height)> boxes)
    {
        var bottom = double.NaN;
        foreach (var (top, height) in boxes)
        {
            var b = top + Math.Max(0, height);
            if (double.IsNaN(bottom) || b > bottom) bottom = b;
        }
        return double.IsNaN(bottom) ? 0 : Math.Round(bottom + 24);
    }

    public static string Imported(string fileName) => "Imported " + fileName;
    public const string NothingToImport = "That file has no text to import";
    public const string NeedsCanvas = "Markdown can only be imported into a canvas page";
}


/// <summary>What importing one Markdown file did: the title that named the page (when it did) and the new box (null: the file had no text).</summary>
public sealed record MarkdownImportResult(string? Title, string? BoxId);
