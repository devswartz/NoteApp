namespace Notivelo.Windows.Controls;

/// <summary>Linux half of apps/windows/Notivelo.Windows/Platform/Windows/BoxTextView.Automation.Windows.cs: the members shared code reads
/// (the page's box-text probe and the box-selected flag). There is no automation peer on Linux yet (AT-SPI through Uno is later work).</summary>
internal sealed partial class BoxTextView
{
    internal string AutomationText => _r?.View.Text ?? "";

    /// <summary>The IME's marked text (the preedit drawn inline, underlined), or null when nothing is being composed: the CI driver's probe
    /// reads it (apps/linux/ci/drive.sh IME phases).</summary>
    internal string? AutomationMarked
    {
        get
        {
            if (_r?.View is not { Marked: { } m } v) return null;
            var from = (int)Math.Min(m.From, (uint)v.Text.Length);
            var to = (int)Math.Min(m.To, (uint)v.Text.Length);
            return to > from ? v.Text.Substring(from, to - from) : "";
        }
    }

    /// <summary>The box has the keyboard (its own focus or its input sink's).</summary>
    internal bool AutomationFocused => _focused;

    /// <summary>The box is selected as a whole (the page draws its frame; Ctrl+C, Ctrl+X, Ctrl+D and Delete act on it).</summary>
    internal bool BoxSelected { get; set; }
}
