using Windows.Foundation;

namespace Notivelo.Windows.Platform;

// The text input seam (docs/rewrite/status/notes/linux-uno-seams.md, after linux-uno-spike-ime.md section 3). The editor (BoxTextView) is an
// ITextInputClient: it keeps the TSF-shaped edit logic it always had (text/selection requests, text and selection updates with ranges, format
// spans, composition start/end, layout requests). Each head provides an ITextInputSource that talks to the OS input method:
//   Windows: CoreTextEditContext (Platform/Windows/CoreTextInputSource.Windows.cs), a one-to-one forward of the events and Notify* calls.
//   Linux:   a hidden TextBox sink on Uno Skia (IBus/Fcitx via X11/Wayland); it drives the same client calls from TextChanged/preedit events.
// Offsets are UTF-16 indices into the client's view text. Ranges are [Start, End) with Start <= End.

public readonly record struct TextRange(int Start, int End);

/// <summary>A composition underline's look, from the input method's format spans (only dotted vs. solid is drawn differently).</summary>
public enum ImeUnderline { None, Solid, Dotted }

/// <summary>Results of a client update the source reports back to the input method.</summary>
public enum TextInputResult { Succeeded, Failed }

/// <summary>Where the composition and the control are, for the input method's candidate window.</summary>
public readonly record struct TextInputLayout(Rect TextBounds, Rect ControlBounds);

/// <summary>The editor side. Calls come on the UI thread from the source; the client never calls the input method back while handling them
/// (it sets its own "in platform call" flag so its Notify* after render are suppressed).</summary>
public interface ITextInputClient
{
    /// <summary>The view text in a range (TSF TextRequested).</summary>
    string InputText(TextRange range);
    /// <summary>The current selection (TSF SelectionRequested); null when there is nothing to edit.</summary>
    TextRange? InputSelection();
    /// <summary>The input method moves the selection (or the caret inside the composition).</summary>
    TextInputResult UpdateSelection(TextRange selection);
    /// <summary>The input method replaces <paramref name="range"/> with <paramref name="text"/> and wants <paramref name="newSelection"/>
    /// afterwards. Inside a composition this edits the marked text; otherwise it is typing (an insert, Enter, Tab, Backspace or a replace).</summary>
    TextInputResult UpdateText(TextRange range, string text, TextRange newSelection);
    /// <summary>A composition clause's underline (TSF FormatUpdating). <paramref name="thick"/>: the clause being converted.</summary>
    TextInputResult UpdateFormat(TextRange range, ImeUnderline underline, bool thick);
    void CompositionStarted();
    void CompositionCompleted();
    /// <summary>The input method took focus away (the composition, if any, is committed).</summary>
    void FocusRemoved();
    /// <summary>Bounds of a range and of the control, in the control's DIPs (the source converts them to whatever the OS wants); null when
    /// there is nothing laid out yet (the request is left as it is).</summary>
    TextInputLayout? InputLayout(TextRange range);
}

/// <summary>The platform side: one per editor, created by <see cref="TextInput.Create"/>. Every Notify* mirrors CoreTextEditContext's.</summary>
public interface ITextInputSource : IDisposable
{
    /// <summary>The editor got the keyboard: start sending it input (CoreTextEditContext.NotifyFocusEnter).</summary>
    void NotifyFocusEnter();
    void NotifyFocusLeave();
    /// <summary>The text changed by something other than the input method: [start, oldEnd) is now newLength long, the selection is <paramref name="selection"/>.</summary>
    void NotifyTextChanged(int start, int oldEnd, int newLength, TextRange selection);
    void NotifySelectionChanged(TextRange selection);
    /// <summary>The text moved on screen (scroll, reflow): the candidate window should follow.</summary>
    void NotifyLayoutChanged();
}

/// <summary>Creates the head's input source for an editor element. Each head implements <c>CreatePlatform</c>
/// (Windows: Platform/Windows/CoreTextInputSource.Windows.cs). A null result means no input method is available (typing falls back to key characters).</summary>
public static partial class TextInput
{
    public static ITextInputSource? Create(Microsoft.UI.Xaml.UIElement owner, ITextInputClient client) => CreatePlatform(owner, client);
    private static partial ITextInputSource? CreatePlatform(Microsoft.UI.Xaml.UIElement owner, ITextInputClient client);
}

/// <summary>System input settings the editor reads (double-click time and distance, caret blink).</summary>
public static partial class InputSettings
{
    /// <summary>Max time between clicks of a double click, in ms.</summary>
    public static partial uint DoubleClickTime();
    /// <summary>Max distance between clicks of a double click, in DIPs-ish physical pixels (SM_CXDOUBLECLK, SM_CYDOUBLECLK).</summary>
    public static partial (int X, int Y) DoubleClickSize();
    /// <summary>Caret blink period in ms; 0 for a solid caret.</summary>
    public static partial int CaretBlinkMs();
}
