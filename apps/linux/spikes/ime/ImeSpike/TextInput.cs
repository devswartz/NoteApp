using Windows.Foundation;
using Windows.System;

namespace ImeSpike;

// The shared seam sketched in docs/rewrite/status/notes/linux-uno-spike-ime.md.
// Shared code (BoxTextView input logic) implements ITextInputClient; each platform supplies one ITextInputSource:
//   Windows: CoreTextEditContext (TSF)      Linux (Uno X11): hidden TextBox sink -> Uno's IBus/Fcitx D-Bus IME
// Both sides speak view offsets (UTF-16 into the session's view string), the same unit EditorSession uses.

/// <summary>What the editor view exposes to the platform's text-input service.</summary>
internal interface ITextInputClient
{
    /// <summary>Committed text: plain typing, IME commit, dead-key result. Replaces the selection (or the marked text).</summary>
    void OnTextCommitted(string text);

    /// <summary>An IME composition started at the caret (selection is replaced when it commits).</summary>
    void OnCompositionStarted();

    /// <summary>Preedit changed. <paramref name="cursor"/> is the IME's cursor inside the preedit.</summary>
    void OnCompositionChanged(string preedit, int cursor);

    /// <summary>Composition finished: committed text (if any) follows through <see cref="OnTextCommitted"/>.</summary>
    void OnCompositionEnded();

    /// <summary>A key the IME did not consume. True = handled by the editor (navigation, editing keys, shortcuts).</summary>
    bool OnKey(VirtualKey key, VirtualKeyModifiers modifiers);

    void OnFocusChanged(bool focused);

    /// <summary>Caret rectangle in the view's own coordinates (DIP); the source maps it to where the OS IME wants it.</summary>
    Rect CaretRect { get; }
}

/// <summary>The platform's text-input service for one editor view.</summary>
internal interface ITextInputSource
{
    void Attach(ITextInputClient client);

    /// <summary>Give the view keyboard focus (and the IME context).</summary>
    void Focus();

    bool IsComposing { get; }

    /// <summary>Caret/box moved or the view scrolled: move the candidate window.</summary>
    void NotifyLayoutChanged();

    /// <summary>The editor changed text/selection by itself (undo, remote edit, click): drop or re-sync IME state.
    /// Windows: NotifyTextChanged/NotifySelectionChanged. Uno sink: nothing to sync (it holds only the preedit).</summary>
    void NotifyEditorChanged();
}
