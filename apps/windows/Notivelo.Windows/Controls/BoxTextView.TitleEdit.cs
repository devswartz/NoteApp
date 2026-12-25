using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using VirtualKey = Windows.System.VirtualKey;
using N = Notivelo.Native;

namespace Notivelo.Windows.Controls;

/// <summary>A task line's title edited in place (the web's TaskRef title input; Apple's title field): a plain press on the title puts the caret where
/// it was pressed, in that one press, and the title is typed in a field over the line in the same font and place, so the text doesn't move (Devon,
/// 1.99.615: a click on a title selected the task line instead). Selecting a task line is its circle with Ctrl/Shift, the line menu, or select mode.
/// Leaving the field saves the title; Escape puts it back. Enter saves it and starts the next task under it with the same settings (the web's
/// taskEnter.ts, the Mac's title field).</summary>
internal sealed partial class BoxTextView
{
    /// <summary>The task whose title is being typed in, its text so far and the caret in it (kept while the box is drawn again).</summary>
    private string? _titleEditId;
    private string _titleEditText = "";
    private int _titleEditCaret;
    private TextBox? _titleBox;

    /// <summary>A press that began a title edit (or moved the caret in the open field): its release is the box's, so nothing after it takes the keyboard
    /// back from the field.</summary>
    private bool _titlePressing;

    /// <summary>While a title is open the title's own release and tap stop at it (the row's pick and the page don't see them).</summary>
    private void HookTitleEdit(TextBlock title, string taskId)
    {
        title.Tapped += (_, e) => { if (_titleEditId == taskId) e.Handled = true; };
        title.PointerReleased += (_, e) => { if (_titleEditId == taskId) e.Handled = true; };
    }

    /// <summary>A plain left press on a task line's text side (the title, the row's padding round it, the gap after the circle) edits the title in place,
    /// the caret where it was pressed or at the end when right of the text. Only presses that missed the title's text block used to reach the box, which
    /// selected the whole line, and the unhandled release then let the page take the keyboard back from the field (Devon: one click must open the
    /// title). The circle, the chips, ⋯ and the grip keep their own presses. With Ctrl/Shift/Alt, picks on the page or select mode, the press goes on as
    /// before. True when it took the press.</summary>
    private bool TitlePressAt(PointerRoutedEventArgs e, global::Windows.Foundation.Point p)
    {
        if (!Interactive || _r is null) return false;
        if (Down(VirtualKey.Control) || Down(VirtualKey.Shift) || Down(VirtualKey.Menu)) return false;
        if (PageId is { } page && (NoteTasks.PicksOn(page).Count > 0 || NoteTasks.SelectMode(page))) return false;
        var box = _boxes.FirstOrDefault(b => !b.Hidden && b.Line.Kind == "taskRef" && p.Y >= b.Y && p.Y < b.Y + b.H);
        if (box?.Line.TaskId is not { } taskId || !_taskRowEls.TryGetValue(taskId, out var row)) return false;
        if (_source.FindTask(taskId) is not { Editable: true } t) return false;
        var titleEl = row.Children.OfType<FrameworkElement>().FirstOrDefault(c => Grid.GetColumn(c) == 1);
        if (titleEl is null || titleEl.ActualWidth <= 0 || titleEl.XamlRoot is null) return false;
        var at = e.GetCurrentPoint(titleEl).Position;
        // left of the gap after the circle, or right of the title (the chips' side): not the title
        if (at.X < -8 || at.X > titleEl.ActualWidth + 4) return false;
        e.Handled = true;
        _titlePressing = true;
        _root.CapturePointer(e.Pointer);
        if (titleEl is TextBox open && ReferenceEquals(open, _titleBox))
        {
            // the field is open already and the press missed it (above or below its text): the caret goes to the pressed spot in it
            var c = TitleCaretAt(open.Text, open.ActualWidth, at.X - open.Padding.Left, at.Y - open.Padding.Top);
            _titleEditCaret = c;
            open.Focus(FocusState.Pointer);
            open.Select(Math.Clamp(c, 0, open.Text.Length), 0);
            return true;
        }
        var pad = titleEl is TextBlock tbk ? tbk.Padding : new Thickness(0);
        BeginTitleEdit(taskId, t.Title, TitleCaretAt(t.Title, titleEl.ActualWidth - pad.Left - pad.Right, at.X - pad.Left, at.Y - pad.Top));
        return true;
    }

    /// <summary>The caret offset in <paramref name="text"/> at (<paramref name="x"/>, <paramref name="y"/>) DIPs from its top left, as the title draws it
    /// (16 px Segoe UI on 24 px lines, wrapped at <paramref name="width"/>): DirectWrite's hit test, so a wrapped title's second line hits too and a press
    /// right of a line puts the caret at that line's end.</summary>
    private int TitleCaretAt(string text, double width, double x, double y)
    {
        if (text.Length == 0) return 0;
        try
        {
            var fmt = new Notivelo.Windows.Platform.TextFormatSpec
            {
                Family = "Segoe UI", Size = 16, Wrap = width > 0 ? Notivelo.Windows.Platform.TextWrap.Wrap : Notivelo.Windows.Platform.TextWrap.NoWrap,
                UniformPitch = 24, Baseline = Baseline(24, 16, false),
            };
            using var l = Notivelo.Windows.Platform.Gfx.Current.CreateLayout(text, fmt, width > 0 ? (float)width : 100000f, 100000f);
            var b = l.LayoutBounds;
            var cy = Math.Clamp(y, 0, Math.Max(0, b.Height - 1));
            l.HitTest((float)x, (float)cy, out var reg, out bool trailing);
            var c = Math.Clamp(reg.CharacterIndex + (trailing ? Math.Max(1, reg.CharacterCount) : 0), 0, text.Length);
            // never inside a surrogate pair
            if (c > 0 && c < text.Length && char.IsLowSurrogate(text[c]) && char.IsHighSurrogate(text[c - 1])) c--;
            return c;
        }
        catch (Exception ex) { Log("title caret", ex); return x <= 0 ? 0 : text.Length; }
    }

    private void BeginTitleEdit(string taskId, string text, int caret)
    {
        if (_titleEditId is { } open && open != taskId) FinishTitleEdit(open, save: true, refocus: false);
        _titleEditId = taskId;
        _titleEditText = text;
        _titleEditCaret = Math.Clamp(caret, 0, text.Length);
        Relaid();
    }

    /// <summary>The field over the title being edited (TaskRow puts it where the title's text block goes). A new field each time the box is drawn;
    /// it takes the keyboard with the caret where the last one had it.</summary>
    private TextBox TitleEditor(string taskId, Brush fg)
    {
        var tb = new TextBox
        {
            Text = _titleEditText,
            FontSize = 16, FontFamily = Ui.Font, Foreground = fg,
            // centred in the row as the title's text block is, one line as tall as its 24 px line plus padding (16 px Segoe UI is 21.28 px
            // high: 1.36 above and below, then the block's 2 px), wrapping as it wraps: the text stays where the title was drawn
            Padding = new Thickness(0, 3.36, 0, 3.36), Margin = new Thickness(0), BorderThickness = new Thickness(0), MinHeight = 0, MinWidth = 0,
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent), TextWrapping = TextWrapping.Wrap,
            VerticalAlignment = VerticalAlignment.Center, AcceptsReturn = false, IsSpellCheckEnabled = false,
        };
        // the focused look keeps the same (no accent underline, no fill): the text stays where the title was drawn
        foreach (var key in new[] { "TextControlBackgroundFocused", "TextControlBackgroundPointerOver", "TextControlBorderBrushFocused", "TextControlBorderBrushPointerOver" })
            tb.Resources[key] = new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(tb, "task-line-title-" + taskId);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(tb, L10n.TaskRowTitleField);
        tb.TextChanged += (_, _) => { if (_titleBox == tb) _titleEditText = tb.Text; };
        tb.SelectionChanged += (_, _) => { if (_titleBox == tb) _titleEditCaret = tb.SelectionStart; };
        tb.KeyDown += (_, e) =>
        {
            if (e.Key == VirtualKey.Enter) { e.Handled = true; TitleEnter(taskId); }
            else if (e.Key == VirtualKey.Escape) { e.Handled = true; FinishTitleEdit(taskId, save: false, refocus: true); }
        };
        tb.LostFocus += (_, _) => tb.DispatcherQueue.TryEnqueue(() =>
        {
            // a field replaced by the next drawing of the box hands over to it; only the current field leaving ends the edit
            if (_titleBox != tb || _titleEditId != taskId || tb.XamlRoot is null) return;
            if (FocusManager.GetFocusedElement(tb.XamlRoot) == tb) return;
            FinishTitleEdit(taskId, save: true, refocus: false);
        });
        tb.Loaded += (_, _) =>
        {
            var tries = 0;
            void Take()
            {
                if (_titleBox != tb || _titleEditId != taskId) return;
                if (tb.Focus(FocusState.Programmatic) && FocusManager.GetFocusedElement(tb.XamlRoot) == tb)
                {
                    tb.Select(Math.Clamp(_titleEditCaret, 0, tb.Text.Length), 0);
                    return;
                }
                if (++tries < 20) tb.DispatcherQueue.TryEnqueue(Take);
            }
            Take();
        };
        _titleBox = tb;
        return tb;
    }

    /// <summary>Draw the box again with its lines laid out anew: the title field replaces the title's text block (and back) in the line layout, which
    /// Render alone only redoes when the text changed (a title press drew nothing new, so the field never showed: BDD run 49127189018).</summary>
    private void Relaid()
    {
        _textRev = ulong.MaxValue;
        Render();
    }

    private void FinishTitleEdit(string taskId, bool save, bool refocus)
    {
        if (_titleEditId != taskId) return;
        var text = _titleEditText;
        _titleEditId = null;
        _titleBox = null;
        var before = _source.FindTask(taskId)?.Title ?? "";
        if (save && text.Trim().Length > 0 && text != before) _source.UpdateTask(taskId, new TaskPatch(Title: text));
        // a title the engine focused (the task Enter made): the keyboard goes back to the box's text with the field, so typing isn't sent to the closed title
        try { if (_session.State() is { FocusTaskId: { } f, Selection: N.EditorSelection.Text sel } && f == taskId) _session.SetSelection(sel.Anchor, sel.Head); }
        catch (Exception ex) { Log("title focus", ex); }
        Relaid();
        if (refocus) Focus(FocusState.Programmatic);
    }

    /// <summary>Enter in the title field: the title is saved and the engine's Enter on a task title makes the next task line (a first subtask when the
    /// task shows notes or subtasks, else the line after it) with the settings of this one (assignee, tags, team, priority, due: <see cref="SendTaskCopies"/>);
    /// the field moves to the new, empty title. With the field empty it only closes, as before: the title is kept and no task is made.</summary>
    private void TitleEnter(string taskId)
    {
        if (_titleEditId != taskId) return;
        var text = _titleEditText;
        if (text.Trim().Length == 0 || !Interactive) { FinishTitleEdit(taskId, save: true, refocus: true); return; }
        _titleEditId = null;
        _titleBox = null;
        var before = _source.FindTask(taskId)?.Title ?? "";
        if (text != before) _source.UpdateTask(taskId, new TaskPatch(Title: text));
        string? made = null;
        try
        {
            if (_composing || _r?.View.Marked is not null) { _session.FinishComposition(); _composing = false; _ime.Clear(); }
            made = TitleEnterRules.NextTask(_session, taskId, text);
        }
        catch (Exception ex) { Log("title enter", ex); }
        if (made is null)
        {
            Relaid();
            Focus(FocusState.Programmatic);
            return;
        }
        // the new task reaches the task list a moment later (its create is queued): its line then draws with the field in it, which takes the
        // keyboard. Until then the box holds it, so it doesn't land on whatever control comes next.
        _titleEditId = made;
        _titleEditText = "";
        _titleEditCaret = 0;
        Relaid();
        Focus(FocusState.Programmatic);
    }
}
