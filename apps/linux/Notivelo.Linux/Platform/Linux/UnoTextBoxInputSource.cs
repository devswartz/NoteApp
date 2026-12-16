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
/// on Windows (where CoreText only delivers text).
/// Focus: the editor (BoxTextView) takes focus on a click; the sink takes it over (GettingFocus redirect, or once loaded after the editor's
/// first GotFocus), and the sink's GotFocus/LostFocus bubble to the editor as its own. While the sink has the keyboard it handles every
/// character it gets (CharacterReceived.Handled), so the editor's key-character fallback never sees them: no double typing.</summary>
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
    public Action? KeySeen;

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
        KeySeen?.Invoke();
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
    // The sink's own layer: a Canvas inside the editor's panel. A Canvas never measures its children into its own size, so the 400 px sink
    // can't change the editor's layout, and Canvas.Left/Top place it on the caret.
    private readonly Canvas _layer = new() { IsHitTestVisible = false, Background = null };
    private Panel? _host;
    private bool _composing, _clearing, _disposed, _focusQueued, _dropNextPaste;
    private TextRange _comp;   // the marked text in the client's view, while composing
    private string _lastAt = "";

    public UnoTextBoxInputSource(UIElement owner, ITextInputClient client)
    {
        _owner = owner;
        _client = client;
        _sink.Composing = () => _composing;
        _sink.KeySeen = () => { if (!SinkTextBox.Down(VirtualKey.Control)) _dropNextPaste = false; };
        _sink.Opacity = 0;
        _sink.IsHitTestVisible = false;
        // Must be a tab stop: a Control with IsTabStop=false can't take focus at all (Focus() returns false), and then the editor keeps the
        // keyboard and types through its key-character fallback with no IME (runs up to 49826289450). The IME spike's sink was a tab stop too.
        _sink.IsTabStop = true;
        _sink.AcceptsReturn = false;
        _sink.IsSpellCheckEnabled = false;
        _sink.IsTextPredictionEnabled = false;
        _sink.Padding = new Thickness(0);
        _sink.BorderThickness = new Thickness(0);
        _sink.MinWidth = 0; _sink.MinHeight = 0;
        _sink.Width = 400; _sink.Height = 20;
        _sink.Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        _layer.Children.Add(_sink);
        _sink.TextChanged += (_, _) => OnSinkText();
        _sink.TextCompositionStarted += (_, _) => OnCompStarted();
        _sink.TextCompositionChanged += (_, a) => OnCompChanged(a.StartIndex, a.Length);
        _sink.TextCompositionEnded += (_, a) => OnCompEnded(a.StartIndex, a.Length);
        _sink.GotFocus += (_, _) => Log("IME_FOCUS", "sink got focus");
        _sink.LostFocus += (_, _) => { Log("IME_FOCUS", "sink lost focus"); if (_composing) { OnCompEnded(-1, -1); } _client.FocusRemoved(); };
        // the editor pastes itself (Ctrl+V bubbles to it); Uno's TextBox still runs its own paste, so its text is dropped (IME spike, run 49799708357)
        _sink.Paste += (_, e) => { e.Handled = true; _dropNextPaste = true; };
        _sink.Loaded += (_, _) => { if (OwnerHasFocus()) QueueSinkFocus("sink loaded"); };
        // Focus aimed at the editor itself (a click: BoxTextView.OnPointerPressed calls Focus(Pointer); the ribbon and menus give it back with
        // Focus(Programmatic)) goes to the sink instead, so the keyboard never leaves the sink while the editor is being edited.
        _owner.GettingFocus += OnOwnerGettingFocus;

        if (owner is FrameworkElement fe) { fe.Loaded += (_, _) => Mount(); fe.Unloaded += (_, _) => Unmount(); }
        Mount();
    }

    private static void Log(string tag, string text) => Notivelo.Linux.LinuxLog.Write(tag, text);
    private static string Q(string s) => "\"" + s.Replace("\"", "\\\"") + "\"";

    /// <summary>Puts the sink's layer into the editor's own element tree (so its key, focus and character events bubble through the editor):
    /// the owner if it is a panel, else the panel that is its content (a UserControl's), else the nearest panel above it.</summary>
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
        if (p is null) { Log("IME", "no panel to put the input sink in"); return; }
        _host = p;
        p.Children.Add(_layer);
    }

    private void Unmount()
    {
        _host?.Children.Remove(_layer);
        _host = null;
    }

    private bool SinkFocused => _sink.FocusState != FocusState.Unfocused;

    private bool OwnerHasFocus()
    {
        try { return _owner.XamlRoot is { } root && ReferenceEquals(FocusManager.GetFocusedElement(root), _owner); }
        catch { return false; }
    }

    private void OnOwnerGettingFocus(UIElement sender, GettingFocusEventArgs a)
    {
        if (_disposed || _host is null || !ReferenceEquals(a.NewFocusedElement, _owner) || !_sink.IsLoaded) return;
        try
        {
            var ok = a.TrySetNewFocusedElement(_sink);
            Log("IME_FOCUS", "editor focus redirected to the sink ok=" + ok + " state=" + a.FocusState);
        }
        catch (Exception e) { Log("IME_FOCUS", "redirect failed " + e.Message); }
    }

    /// <summary>Gives the keyboard to the sink once the editor has it. Never from inside a focus event (the focus manager is mid-change then)
    /// and never before the sink is loaded (Focus() on an element not yet in the live tree fails): the sink is created in the editor's first
    /// GotFocus, so that first hand-over waits for the sink's Loaded.</summary>
    private void QueueSinkFocus(string why)
    {
        if (_disposed || _focusQueued) return;
        if (!_sink.IsLoaded) { Log("IME_FOCUS", why + ": waiting for the sink to load"); return; }
        var dq = _sink.DispatcherQueue ?? Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread();
        _focusQueued = true;
        dq.TryEnqueue(() =>
        {
            _focusQueued = false;
            if (_disposed || SinkFocused || !OwnerHasFocus()) return;
            var ok = _sink.Focus(FocusState.Pointer);
            Log("IME_FOCUS", "sink focus (" + why + ") ok=" + ok);
            NotifyLayoutChanged();
        });
    }

    // ---- editor -> input method ----

    public void NotifyFocusEnter()
    {
        Mount();
        NotifyLayoutChanged();
        if (!SinkFocused) QueueSinkFocus("editor focus");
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
            // InputLayout is in the editor's DIPs; the sink lives in _layer (at the panel's origin, the editor's own origin for a UserControl)
            var p = _owner.TransformToVisual(_layer).TransformPoint(new Point(caret.X, caret.Y));
            Canvas.SetLeft(_sink, p.X);
            Canvas.SetTop(_sink, p.Y);
            _sink.Height = Math.Max(1, caret.Height);
            // the caret in window pixels, for the CI driver's candidate-window check (apps/linux/ci/probe.py candidate)
            var scale = _owner.XamlRoot?.RasterizationScale ?? 1;
            var w = _owner.TransformToVisual(null).TransformPoint(new Point(caret.X, caret.Y));
            var at = $"window=({w.X * scale:0.#},{w.Y * scale:0.#}) h={caret.Height * scale:0.#} composing={_composing}";
            if (at != _lastAt) { _lastAt = at; Log("SINK_AT", at); }
        }
        catch (Exception e) { Log("IME", "layout " + e.Message); }
    }

    // ---- input method -> editor ----

    private void OnSinkText()
    {
        if (_clearing || _composing) return;
        var t = _sink.Text;
        if (t.Length == 0) return;
        Clear();
        // Text from the sink's own Ctrl chords (its paste, its undo) is not typing: the editor ran the chord itself (it bubbled there)
        if (_dropNextPaste || (SinkTextBox.Down(VirtualKey.Control) && !SinkTextBox.Down(VirtualKey.Menu)))
        {
            Log("IME_DROPPED", Q(t) + " paste=" + _dropNextPaste);
            _dropNextPaste = false;
            return;
        }
        var sel = _client.InputSelection() ?? new TextRange(0, 0);
        var caret = sel.Start + t.Length;
        Log("IME_TEXT", Q(t));
        _client.UpdateText(sel, t, new TextRange(caret, caret));
        NotifyLayoutChanged();
    }

    private void OnCompStarted()
    {
        if (_composing) return;
        _composing = true;
        var sel = _client.InputSelection() ?? new TextRange(0, 0);
        _comp = sel;   // the first update replaces the selection
        Log("IME_COMP_START", "at=" + sel.Start);
        _client.CompositionStarted();
    }

    private void OnCompChanged(int start, int length)
    {
        if (!_composing) OnCompStarted();
        var t = _sink.Text;
        var preedit = start >= 0 && length >= 0 && start + length <= t.Length ? t.Substring(start, length) : t;
        var cursor = Math.Clamp(_sink.SelectionStart - Math.Max(0, start), 0, preedit.Length);
        var at = _comp.Start;
        Log("IME_COMP_UPDATE", "preedit=" + Q(preedit) + " cursor=" + cursor);
        _client.UpdateText(_comp, preedit, new TextRange(at + cursor, at + cursor));
        _comp = new TextRange(at, at + preedit.Length);
        if (preedit.Length > 0) _client.UpdateFormat(_comp, ImeUnderline.Solid, false);
        NotifyLayoutChanged();
    }

    private void OnCompEnded(int start, int length)
    {
        if (!_composing) return;
        var t = _sink.Text;
        // Uno puts the committed text where the composition was and reports that range (length 0: cancelled); the sink holds nothing else
        var committed = start >= 0 && length >= 0 && start + length <= t.Length ? t.Substring(start, length) : t;
        var at = _comp.Start;
        Log("IME_COMMIT", Q(committed));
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
        _owner.GettingFocus -= OnOwnerGettingFocus;
        Unmount();
    }
}
