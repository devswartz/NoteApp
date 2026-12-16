using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Windows.Foundation;
using Windows.System;

namespace Notivelo.Windows.Platform;

/// <summary>Linux: the text input seam over a hidden Uno TextBox (option (a) of the IME spike, docs/rewrite/status/notes/linux-uno-spike-ime.md).
/// Uno's X11 host sends IBus/Fcitx commit and preedit only to a focused TextBox and puts the candidate window at its caret, so each editor gets
/// an invisible, non-hit-testable TextBox placed on its caret. What lands in it is turned into the same ITextInputClient calls CoreTextEditContext
/// makes on Windows (UpdateText with ranges, composition start/end, format spans), and it is kept empty between compositions.
/// Keys: editing and navigation keys and Ctrl/Alt chords are not handled by the sink, so they bubble on to the editor's own OnKeyDown, exactly as
/// on Windows (where CoreText only delivers text).</summary>
public static partial class TextInput
{
    private static partial ITextInputSource? CreatePlatform(UIElement owner, ITextInputClient client)
    {
        try { return new UnoTextBoxInputSource(owner, client); }
        catch (Exception e) { Notivelo.Linux.LinuxLog.Write("IME", "no input source: " + e.Message); return null; }
    }
}

/// <summary>Linux: GTK's defaults (double click 400 ms within 5 px); the caret blinks with the Windows default half-period, so both look alike.</summary>
public static partial class InputSettings
{
    public static partial uint DoubleClickTime() => 400;
    public static partial (int X, int Y) DoubleClickSize() => (5, 5);
    public static partial int CaretBlinkMs() => Environment.GetEnvironmentVariable("NOTIVELO_NO_BLINK") is { Length: > 0 } ? 0 : 530;
}

internal sealed class SinkTextBox : TextBox
{
    public Func<bool>? Composing;

    private static bool EditingKey(VirtualKey k) => k is VirtualKey.Back or VirtualKey.Delete or VirtualKey.Enter or VirtualKey.Tab or VirtualKey.Escape
        or VirtualKey.Left or VirtualKey.Right or VirtualKey.Up or VirtualKey.Down or VirtualKey.Home or VirtualKey.End
        or VirtualKey.PageUp or VirtualKey.PageDown or VirtualKey.Insert || (k >= VirtualKey.F1 && k <= VirtualKey.F24);

    internal static bool Down(VirtualKey k)
    {
        try { return Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(k).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down); }
        catch { return false; }
    }

    protected override void OnKeyDown(KeyRoutedEventArgs e)
    {
        if (Composing?.Invoke() != true && (EditingKey(e.Key) || Down(VirtualKey.Control) || Down(VirtualKey.Menu)))
            return;   // not handled: it bubbles to the editor
        base.OnKeyDown(e);
    }

    protected override void OnCharacterReceived(CharacterReceivedRoutedEventArgs e)
    {
        var c = e.Character;
        if (Composing?.Invoke() != true && (c < 0x20 || c == 0x7f || Down(VirtualKey.Control) || Down(VirtualKey.Menu))) return;
        base.OnCharacterReceived(e);
        e.Handled = true;   // the sink delivers this text through UpdateText; the editor's key-character fallback must not type it again
    }
}

internal sealed class UnoTextBoxInputSource : ITextInputSource
{
    private readonly UIElement _owner;
    private readonly ITextInputClient _client;
    private readonly SinkTextBox _sink = new();
    private Panel? _host;
    private bool _composing, _clearing, _disposed;
    private TextRange _comp;   // the marked text in the client's view, while composing

    public UnoTextBoxInputSource(UIElement owner, ITextInputClient client)
    {
        _owner = owner;
        _client = client;
        _sink.Composing = () => _composing;
        _sink.Opacity = 0;
        _sink.IsHitTestVisible = false;
        _sink.IsTabStop = false;
        _sink.AcceptsReturn = false;
        _sink.IsSpellCheckEnabled = false;
        _sink.IsTextPredictionEnabled = false;
        _sink.Padding = new Thickness(0);
        _sink.BorderThickness = new Thickness(0);
        _sink.MinWidth = 0; _sink.MinHeight = 0;
        _sink.Width = 400; _sink.Height = 20;
        _sink.HorizontalAlignment = HorizontalAlignment.Left;
        _sink.VerticalAlignment = VerticalAlignment.Top;
        _sink.Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        _sink.TextChanged += (_, _) => OnSinkText();
        _sink.TextCompositionStarted += (_, _) => OnCompStarted();
        _sink.TextCompositionChanged += (_, a) => OnCompChanged(a.StartIndex, a.Length);
        _sink.TextCompositionEnded += (_, _) => OnCompEnded();
        _sink.LostFocus += (_, _) => { if (_composing) { OnCompEnded(); } _client.FocusRemoved(); };
        _sink.Paste += (_, e) => e.Handled = true;   // the editor pastes itself (Ctrl+V bubbles to it)

        if (owner is FrameworkElement fe) { fe.Loaded += (_, _) => Mount(); fe.Unloaded += (_, _) => Unmount(); }
        Mount();
    }

    /// <summary>Puts the sink into the editor's own element tree (so its key events bubble through the editor): the owner if it is a panel,
    /// else the panel that is its content (a UserControl's), else the nearest panel above it.</summary>
    private void Mount()
    {
        if (_disposed || _host is not null) return;
        Panel? p = _owner switch
        {
            Panel panel => panel,
            UserControl { Content: Panel inner } => inner,
            ContentControl { Content: Panel inner } => inner,
            Border { Child: Panel inner } => inner,
            _ => null,
        };
        if (p is null)
            for (DependencyObject? d = _owner; d is not null; d = VisualTreeHelper.GetParent(d))
                if (d is Panel up) { p = up; break; }
        if (p is null) return;
        _host = p;
        if (p is Canvas) { Canvas.SetLeft(_sink, 0); Canvas.SetTop(_sink, 0); }
        p.Children.Add(_sink);
    }

    private void Unmount()
    {
        _host?.Children.Remove(_sink);
        _host = null;
    }

    // ---- editor -> input method ----

    public void NotifyFocusEnter()
    {
        Mount();
        NotifyLayoutChanged();
        if (_sink.FocusState == FocusState.Unfocused) _sink.Focus(FocusState.Programmatic);
    }

    public void NotifyFocusLeave()
    {
        if (_composing) Clear();
        _composing = false;
    }

    public void NotifyTextChanged(int start, int oldEnd, int newLength, TextRange selection)
    {
        // an edit not from the input method ends a composition here (the editor has already taken the marked text as typed)
        if (_composing) { _composing = false; Clear(); }
        NotifyLayoutChanged();
    }

    public void NotifySelectionChanged(TextRange selection) => NotifyLayoutChanged();

    /// <summary>Moves the sink onto the caret: Uno reads the focused TextBox's caret on each IME update and sends it to IBus/Fcitx.</summary>
    public void NotifyLayoutChanged()
    {
        if (_host is null) return;
        try
        {
            var sel = _client.InputSelection() ?? new TextRange(0, 0);
            if (_client.InputLayout(_composing ? _comp : sel) is not { } layout) return;   // null: leave the sink where it is
            var caret = layout.TextBounds;
            // InputLayout is in the editor's DIPs; the sink lives in _host
            var p = ReferenceEquals(_host, _owner) ? new Point(caret.X, caret.Y) : _owner.TransformToVisual(_host).TransformPoint(new Point(caret.X, caret.Y));
            if (_host is Canvas) { Canvas.SetLeft(_sink, p.X); Canvas.SetTop(_sink, p.Y); }
            else _sink.Margin = new Thickness(p.X, p.Y, 0, 0);
            _sink.Height = Math.Max(1, caret.Height);
        }
        catch (Exception e) { Notivelo.Linux.LinuxLog.Write("IME", "layout " + e.Message); }
    }

    // ---- input method -> editor ----

    private void OnSinkText()
    {
        if (_clearing || _composing) return;
        var t = _sink.Text;
        if (t.Length == 0) return;
        Clear();
        var sel = _client.InputSelection() ?? new TextRange(0, 0);
        var caret = sel.Start + t.Length;
        _client.UpdateText(sel, t, new TextRange(caret, caret));
        NotifyLayoutChanged();
    }

    private void OnCompStarted()
    {
        if (_composing) return;
        _composing = true;
        var sel = _client.InputSelection() ?? new TextRange(0, 0);
        _comp = sel;   // the first update replaces the selection
        _client.CompositionStarted();
    }

    private void OnCompChanged(int start, int length)
    {
        if (!_composing) OnCompStarted();
        var t = _sink.Text;
        var preedit = start >= 0 && start + length <= t.Length ? t.Substring(start, length) : t;
        var cursor = Math.Clamp(_sink.SelectionStart - Math.Max(0, start), 0, preedit.Length);
        var at = _comp.Start;
        _client.UpdateText(_comp, preedit, new TextRange(at + cursor, at + cursor));
        _comp = new TextRange(at, at + preedit.Length);
        if (preedit.Length > 0) _client.UpdateFormat(_comp, ImeUnderline.Solid, false);
        NotifyLayoutChanged();
    }

    private void OnCompEnded()
    {
        if (!_composing) return;
        var committed = _sink.Text;
        var at = _comp.Start;
        _client.UpdateText(_comp, committed, new TextRange(at + committed.Length, at + committed.Length));
        _composing = false;
        Clear();
        _client.CompositionCompleted();
        NotifyLayoutChanged();
    }

    private void Clear()
    {
        _clearing = true;
        try { _sink.Text = ""; }
        finally { _clearing = false; }
    }

    public void Dispose()
    {
        _disposed = true;
        Unmount();
    }
}
