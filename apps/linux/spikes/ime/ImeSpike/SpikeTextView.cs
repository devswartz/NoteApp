using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Documents;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.ApplicationModel.DataTransfer;
using Windows.Foundation;
using Windows.System;

namespace ImeSpike;

/// <summary>A one-line "text box" that draws its own text, selection, preedit underline and caret (no TextBox look),
/// like Notivelo's BoxTextView on Win2D. Input arrives only through <see cref="ITextInputSource"/>.</summary>
internal sealed class SpikeTextView : UserControl, ITextInputClient
{
    private const double Pad = 8;
    private const double FontPx = 22;
    private static readonly FontFamily Font = new("DejaVu Sans, Noto Sans CJK JP, Noto Sans CJK SC");

    private readonly EditorModel _model = new();
    private readonly Canvas _root = new();
    private readonly Rectangle _selection = new() { Fill = new SolidColorBrush(ColorHelper.FromArgb(0x66, 0x33, 0x99, 0xFF)) };
    private readonly Rectangle _caret = new() { Width = 2, Fill = new SolidColorBrush(Colors.Black) };
    private readonly Rectangle _frame = new() { StrokeThickness = 1 };
    private readonly TextBlock _text = new() { FontFamily = Font, FontSize = FontPx, Foreground = new SolidColorBrush(Colors.Black) };
    private readonly TextBlock _measure = new() { FontFamily = Font, FontSize = FontPx, Opacity = 0, IsHitTestVisible = false };
    private readonly ITextInputSource _input;
    private double _barWidth = double.NaN;
    private double _lineHeight = FontPx * 1.3;
    private bool _focused;

    public event Action<string>? StateChanged;

    public SpikeTextView(double width, double height)
    {
        Width = width;
        Height = height;
        _root.Width = width;
        _root.Height = height;
        _root.Background = new SolidColorBrush(Colors.White);
        _frame.Width = width;
        _frame.Height = height;
        _root.Children.Add(_frame);
        _root.Children.Add(_selection);
        Canvas.SetLeft(_text, Pad);
        Canvas.SetTop(_text, Pad);
        _root.Children.Add(_text);
        _root.Children.Add(_caret);
        _root.Children.Add(_measure);

        var sink = new SinkTextBox { FontFamily = Font, FontSize = FontPx };
        _root.Children.Add(sink);
        _input = new UnoTextBoxInputSource(sink);
        _input.Attach(this);

        Content = _root;
        _root.PointerPressed += OnPointerPressed;
        Loaded += (_, _) => { Render("loaded"); };
    }

    public EditorModel Model => _model;

    public void FocusEditor() => _input.Focus();

    // ---- ITextInputClient ----

    public void OnTextCommitted(string text)
    {
        EventLog.Write("COMMIT", EventLog.Q(text));
        _model.Insert(text);
        Render("commit");
    }

    public void OnCompositionStarted()
    {
        EventLog.Write("EDITOR_COMP_START", $"at={_model.SelStart}");
        _model.SetMarked(null, 0);
        Render("comp-start");
    }

    public void OnCompositionChanged(string preedit, int cursor)
    {
        EventLog.Write("PREEDIT", $"{EventLog.Q(preedit)} cursor={cursor}");
        _model.SetMarked(preedit, cursor);
        Render("preedit");
    }

    public void OnCompositionEnded()
    {
        EventLog.Write("EDITOR_COMP_END", "");
        _model.SetMarked(null, 0);
        Render("comp-end");
    }

    public bool OnKey(VirtualKey key, VirtualKeyModifiers mods)
    {
        var ctrl = mods.HasFlag(VirtualKeyModifiers.Control);
        var shift = mods.HasFlag(VirtualKeyModifiers.Shift);
        string action;
        switch (key)
        {
            case VirtualKey.Left: _model.Left(shift, ctrl); action = ctrl ? "word-left" : "left"; break;
            case VirtualKey.Right: _model.Right(shift, ctrl); action = ctrl ? "word-right" : "right"; break;
            case VirtualKey.Home: case VirtualKey.Up: _model.MoveTo(0, shift); action = "home"; break;
            case VirtualKey.End: case VirtualKey.Down: _model.MoveTo(_model.Text.Length, shift); action = "end"; break;
            case VirtualKey.Back: _model.Backspace(); action = "backspace"; break;
            case VirtualKey.Delete: _model.Delete(); action = "delete"; break;
            case VirtualKey.Enter: action = "enter (session.Key(\"Enter\") in the app)"; break;
            case VirtualKey.Tab: action = shift ? "shift-tab (outdent)" : "tab (indent)"; break;
            case VirtualKey.A when ctrl: _model.SelectAll(); action = "select-all"; break;
            case VirtualKey.C when ctrl: Copy(); action = "copy"; break;
            case VirtualKey.X when ctrl: Copy(); _model.Insert(""); action = "cut"; break;
            case VirtualKey.V when ctrl: _ = PasteAsync(); action = "paste"; break;
            case VirtualKey.Z when ctrl: action = "undo (not in spike)"; break;
            case VirtualKey.B when ctrl: action = "bold (not in spike)"; break;
            default: return false;
        }
        EventLog.Write("EDIT", $"{action} shift={shift} ctrl={ctrl}");
        Render(action);
        return true;
    }

    public void OnFocusChanged(bool focused)
    {
        _focused = focused;
        Render(focused ? "focus" : "blur");
    }

    public Rect CaretRect
    {
        get
        {
            // Uno's sink is empty between compositions (its caret is at its origin) and holds only the preedit while
            // composing, so it sits at the composition start; its own caret then tracks the IME cursor in the preedit.
            var at = _model.Marked is not null ? _model.SelStart : _model.Head;
            return new Rect(Pad + TextWidth(_model.Text[..at]), Pad, 1, _lineHeight);
        }
    }

    // ---- drawing ----

    private double TextWidth(string s)
    {
        if (double.IsNaN(_barWidth))
        {
            _measure.Text = "Ag|";
            _measure.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            _lineHeight = Math.Max(1, _measure.DesiredSize.Height);
            _measure.Text = "|";
            _measure.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            _barWidth = _measure.DesiredSize.Width;
        }
        if (s.Length == 0) return 0;
        _measure.Text = s + "|";  // the bar keeps trailing spaces measured
        _measure.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
        return Math.Max(0, _measure.DesiredSize.Width - _barWidth);
    }

    private void Render(string why)
    {
        var m = _model;
        _text.Inlines.Clear();
        double caretX;
        if (m.Marked is { } marked)
        {
            _text.Inlines.Add(new Run { Text = m.Text[..m.SelStart] });
            _text.Inlines.Add(new Run { Text = marked, TextDecorations = Windows.UI.Text.TextDecorations.Underline, Foreground = new SolidColorBrush(Colors.DarkBlue) });
            _text.Inlines.Add(new Run { Text = m.Text[m.SelEnd..] });
            caretX = TextWidth(m.Text[..m.SelStart] + marked[..m.MarkedCursor]);
            _selection.Visibility = Visibility.Collapsed;
        }
        else
        {
            _text.Inlines.Add(new Run { Text = m.Text });
            caretX = TextWidth(m.Text[..m.Head]);
            if (m.HasSelection)
            {
                var x0 = TextWidth(m.Text[..m.SelStart]);
                var x1 = TextWidth(m.Text[..m.SelEnd]);
                Canvas.SetLeft(_selection, Pad + x0);
                Canvas.SetTop(_selection, Pad);
                _selection.Width = Math.Max(1, x1 - x0);
                _selection.Height = _lineHeight;
                _selection.Visibility = Visibility.Visible;
            }
            else _selection.Visibility = Visibility.Collapsed;
        }

        Canvas.SetLeft(_caret, Pad + caretX);
        Canvas.SetTop(_caret, Pad);
        _caret.Height = _lineHeight;
        _caret.Visibility = _focused && (!m.HasSelection || m.Marked is not null) ? Visibility.Visible : Visibility.Collapsed;
        _frame.Stroke = new SolidColorBrush(_focused ? Colors.DodgerBlue : Colors.Gray);

        _input.NotifyLayoutChanged();

        try
        {
            var p = _root.TransformToVisual(null).TransformPoint(new Point(Pad + caretX, Pad));
            EventLog.Write("CARET", $"window=({p.X:0.#},{p.Y:0.#}) h={_lineHeight:0.#}");
        }
        catch { }

        var json = System.Text.Json.JsonSerializer.Serialize(m.Snapshot(_focused, _input.IsComposing), EventLog.Json);
        EventLog.Write("STATE", json);
        StateChanged?.Invoke($"[{why}] {json}");
    }

    private void OnPointerPressed(object sender, PointerRoutedEventArgs e)
    {
        var x = e.GetCurrentPoint(_root).Position.X - Pad;
        int best = 0;
        double bestD = double.MaxValue;
        for (int i = 0; i <= _model.Text.Length; i = i == _model.Text.Length ? i + 1 : _model.NextBoundary(i))
        {
            var d = Math.Abs(TextWidth(_model.Text[..i]) - x);
            if (d < bestD) { bestD = d; best = i; }
        }
        var shift = e.KeyModifiers.HasFlag(VirtualKeyModifiers.Shift);
        EventLog.Write("POINTER", $"x={x:0.#} -> offset={best} shift={shift}");
        if (!_input.IsComposing) _model.MoveTo(best, shift);
        _input.Focus();
        Render("click");
        e.Handled = true;
    }

    private void Copy()
    {
        var dp = new DataPackage();
        dp.SetText(_model.SelectedText);
        Clipboard.SetContent(dp);
        EventLog.Write("CLIPBOARD_SET", EventLog.Q(_model.SelectedText));
    }

    private async Task PasteAsync()
    {
        try
        {
            var content = Clipboard.GetContent();
            if (!content.Contains(StandardDataFormats.Text)) { EventLog.Write("CLIPBOARD_GET", "no text"); return; }
            var t = await content.GetTextAsync();
            EventLog.Write("CLIPBOARD_GET", EventLog.Q(t));
            _model.Insert(t);
            Render("paste-done");
        }
        catch (Exception ex) { EventLog.Write("CLIPBOARD_GET", "error " + ex.Message); }
    }
}
