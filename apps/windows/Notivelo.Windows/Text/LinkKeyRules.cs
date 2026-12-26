namespace Notivelo.Windows.Text;

/// <summary>Parity gap #28: what Ctrl+K does while a box has the keyboard (the web's NoteEditor key handler with openLinkEditor). With text selected, or the caret in
/// (or right after) a link, it edits the link; with only a caret the box leaves the key to the shell, which opens the search palette as everywhere else.</summary>
internal static class LinkKeyRules
{
    public static bool EditsLink(bool hasSelection, bool caretInLink) => hasSelection || caretInLink;
}
