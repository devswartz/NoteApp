using Microsoft.UI.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Windows.Foundation;
using Windows.System;
using Windows.UI.Core;

namespace ImeSpike;

/// <summary>A real Uno TextBox used only as the IME/keyboard endpoint. Uno's X11 host routes IBus/Fcitx
/// (D-Bus) commit + preedit only to the focused TextBox, and places the candidate window at that TextBox's caret.
/// It is transparent, not hit-testable, kept empty between compositions, and sits exactly at our caret.</summary>
internal sealed class SinkTextBox : TextBox
{
    public Func<VirtualKey, bool>? KeyFilter;
    public Func<char, bool>? CharFilter;
    public Action<VirtualKey, bool>? KeyObserver;

    protected override void OnKeyDown(KeyRoutedEventArgs e)
    {
        KeyObserver?.Invoke(e.Key, true);
        if (KeyFilter?.Invoke(e.Key) == true)
        {
            e.Handled = true;
            return;
        }
        base.OnKeyDown(e);
    }

    protected override void OnKeyUp(KeyRoutedEventArgs e)
    {
        KeyObserver?.Invoke(e.Key, false);
        base.OnKeyUp(e);
    }

    protected override void OnCharacterReceived(CharacterReceivedRoutedEventArgs e)
    {
        if (CharFilter?.Invoke(e.Character) == true)
        {
            e.Handled = true;
            return;
        }
        base.OnCharacterReceived(e);
    }
}

/// <summary>ITextInputSource for Uno Skia desktop (X11): option (a) of the spike, the hidden-TextBox sink.</summary>
internal sealed class UnoTextBoxInputSource : ITextInputSource
{
    private readonly SinkTextBox _sink;
    private ITextInputClient? _client;
    private bool _composing;
    private bool _clearing;
    private bool _ctrl, _shift, _alt;
    // Uno's TextBox still runs its own Ctrl+V (and Ctrl+Z undo) when OnKeyDown is handled and Paste.Handled is set,
    // so text that lands in the sink while an editor-handled Ctrl chord is down, or right after a Paste event, is dropped.
    private VirtualKey _chordKey = VirtualKey.None;
    private bool _dropNextPaste;

    public UnoTextBoxInputSource(SinkTextBox sink)
    {
        _sink = sink;
        _sink.Opacity = 0;                 // invisible, but still focusable and laid out (caret geometry for the IME)
        _sink.IsHitTestVisible = false;    // pointer input goes to the custom view
        _sink.IsTabStop = true;
        _sink.AcceptsReturn = false;
        _sink.IsSpellCheckEnabled = false;
        _sink.IsTextPredictionEnabled = false;
        _sink.Padding = new Thickness(0);
        _sink.BorderThickness = new Thickness(0);
        _sink.MinWidth = 0;
        _sink.MinHeight = 0;
        _sink.Width = 600;
        _sink.Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent);

        _sink.KeyObserver = ObserveKey;
        _sink.KeyFilter = OnKeyDown;
        _sink.CharFilter = OnChar;
        _sink.TextChanged += (_, _) => OnSinkTextChanged();
        _sink.SelectionChanged += (_, _) => EventLog.Write("SINK_SEL", $"start={_sink.SelectionStart} len={_sink.SelectionLength} text={EventLog.Q(_sink.Text)}");
        _sink.TextCompositionStarted += (_, a) => OnCompStarted(a.StartIndex, a.Length);
        _sink.TextCompositionChanged += (_, a) => OnCompChanged(a.StartIndex, a.Length);
        _sink.TextCompositionEnded += (_, a) => OnCompEnded(a.StartIndex, a.Length);
        _sink.GotFocus += (_, _) => { EventLog.Write("FOCUS", "sink got focus"); _client?.OnFocusChanged(true); };
        _sink.LostFocus += (_, _) => { EventLog.Write("FOCUS", "sink lost focus"); _client?.OnFocusChanged(false); };
        _sink.Paste += (_, e) => { EventLog.Write("SINK_PASTE", "sink paste will be dropped (editor pastes itself)"); e.Handled = true; _dropNextPaste = true; };
    }

    public bool IsComposing => _composing;

    public void Attach(ITextInputClient client) => _client = client;

    public void Focus()
    {
        var ok = _sink.Focus(FocusState.Pointer);
        EventLog.Write("FOCUS_REQ", $"ok={ok}");
    }

    public void NotifyEditorChanged() { /* nothing mirrored: the sink only ever holds the current preedit */ }

    /// <summary>Moves the sink so its caret (at its origin while empty) sits on ours. Uno reads the sink's caret
    /// geometry on every IME session update and sends it to IBus/Fcitx (SetCursorLocation).</summary>
    public void NotifyLayoutChanged()
    {
        if (_client is null) return;
        var r = _client.CaretRect;
        Canvas.SetLeft(_sink, r.X);
        Canvas.SetTop(_sink, r.Y);
        _sink.Height = Math.Max(1, r.Height);
        try
        {
            _sink.UpdateLayout();
            var p = _sink.TransformToVisual(null).TransformPoint(new Point(0, 0));
            EventLog.Write("SINK_AT", $"window=({p.X:0.#},{p.Y:0.#}) h={r.Height:0.#} scale={_sink.XamlRoot?.RasterizationScale ?? 0}");
        }
        catch (Exception e) { EventLog.Write("SINK_AT", "error " + e.Message); }
    }

    private void ObserveKey(VirtualKey key, bool down)
    {
        switch (key)
        {
            case VirtualKey.Control or VirtualKey.LeftControl or VirtualKey.RightControl: _ctrl = down; break;
            case VirtualKey.Shift or VirtualKey.LeftShift or VirtualKey.RightShift: _shift = down; break;
            case VirtualKey.Menu or VirtualKey.LeftMenu or VirtualKey.RightMenu: _alt = down; break;
        }
        if (!down)
        {
            if (key == _chordKey) _chordKey = VirtualKey.None;
            EventLog.Write("KEYUP", key.ToString());
        }
    }

    private VirtualKeyModifiers Modifiers()
    {
        var m = VirtualKeyModifiers.None;
        if (_ctrl || IsDown(VirtualKey.Control)) m |= VirtualKeyModifiers.Control;
        if (_shift || IsDown(VirtualKey.Shift)) m |= VirtualKeyModifiers.Shift;
        if (_alt || IsDown(VirtualKey.Menu)) m |= VirtualKeyModifiers.Menu;
        return m;
    }

    private static bool IsDown(VirtualKey k)
    {
        try { return InputKeyboardSource.GetKeyStateForCurrentThread(k).HasFlag(CoreVirtualKeyStates.Down); }
        catch { return false; }
    }

    private bool OnKeyDown(VirtualKey key)
    {
        var mods = Modifiers();
        if (!mods.HasFlag(VirtualKeyModifiers.Control)) _dropNextPaste = false;  // a paste that never produced text
        var handled = !_composing && _client?.OnKey(key, mods) == true;
        if (handled && mods.HasFlag(VirtualKeyModifiers.Control)) _chordKey = key;
        EventLog.Write("KEYDOWN", $"key={key} mods={mods} composing={_composing} handledByEditor={handled}");
        return handled;
    }

    private bool OnChar(char c)
    {
        // Control characters and Ctrl/Alt chords are editor commands, never text.
        var mods = Modifiers();
        var swallow = !_composing && (c < 0x20 || c == 0x7f || mods.HasFlag(VirtualKeyModifiers.Control) || mods.HasFlag(VirtualKeyModifiers.Menu));
        EventLog.Write("CHAR", $"U+{(int)c:X4} {EventLog.Q(c.ToString())} swallowed={swallow}");
        return swallow;
    }

    private void OnSinkTextChanged()
    {
        if (_clearing) return;
        var t = _sink.Text;
        EventLog.Write("SINK_TEXT", $"{EventLog.Q(t)} composing={_composing}");
        if (_composing || t.Length == 0) return;
        if (_chordKey != VirtualKey.None || _dropNextPaste)
        {
            EventLog.Write("SINK_DROPPED", $"{EventLog.Q(t)} chord={_chordKey} paste={_dropNextPaste}");
            _dropNextPaste = false;
            Clear();
            return;
        }
        Clear();
        _client?.OnTextCommitted(t);
    }

    private void OnCompStarted(int start, int length)
    {
        _composing = true;
        EventLog.Write("COMP_START", $"start={start} len={length} sink={EventLog.Q(_sink.Text)}");
        _client?.OnCompositionStarted();
    }

    private void OnCompChanged(int start, int length)
    {
        var t = _sink.Text;
        var preedit = start >= 0 && start + length <= t.Length ? t.Substring(start, length) : t;
        var cursor = Math.Clamp(_sink.SelectionStart - Math.Max(0, start), 0, preedit.Length);
        EventLog.Write("COMP_UPDATE", $"start={start} len={length} preedit={EventLog.Q(preedit)} cursor={cursor} sink={EventLog.Q(t)}");
        _client?.OnCompositionChanged(preedit, cursor);
    }

    private void OnCompEnded(int start, int length)
    {
        _composing = false;
        var committed = _sink.Text;
        EventLog.Write("COMP_END", $"start={start} len={length} sink={EventLog.Q(committed)}");
        Clear();
        _client?.OnCompositionEnded();
        if (committed.Length > 0) _client?.OnTextCommitted(committed);
    }

    private void Clear()
    {
        _clearing = true;
        try { _sink.Text = ""; }
        finally { _clearing = false; }
    }
}
