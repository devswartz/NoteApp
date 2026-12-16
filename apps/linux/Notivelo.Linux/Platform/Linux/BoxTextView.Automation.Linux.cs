namespace Notivelo.Windows.Controls;

/// <summary>Linux half of apps/windows/Notivelo.Windows/Platform/Windows/BoxTextView.Automation.Windows.cs: the members shared code reads
/// (the page's box-text probe and the box-selected flag). There is no automation peer on Linux yet (AT-SPI through Uno is later work).</summary>
internal sealed partial class BoxTextView
{
    internal string AutomationText => _r?.View.Text ?? "";

    /// <summary>The box is selected as a whole (the page draws its frame; Ctrl+C, Ctrl+X, Ctrl+D and Delete act on it).</summary>
    internal bool BoxSelected { get; set; }
}
