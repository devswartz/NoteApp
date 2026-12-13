using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using VirtualKey = Windows.System.VirtualKey;

namespace Notivelo.Windows.Controls;

/// <summary>A task line's title edited in place (the web's TaskRef title input; Apple's title field): a plain press on the title puts the caret where
/// it was pressed, in that one press, and the title is typed in a field over the line in the same font and place, so the text doesn't move (Devon,
/// 1.99.615: a click on a title selected the task line instead). Selecting a task line is its circle with Ctrl/Shift, the line menu, or select mode.
/// Enter or leaving the field saves the title; Escape puts it back.</summary>
internal sealed partial class BoxTextView
{
    /// <summary>The task whose title is being typed in, its text so far and the caret in it (kept while the box is drawn again).</summary>
    private string? _titleEditId;
    private string _titleEditText = "";
    private int _titleEditCaret;
    private TextBox? _titleBox;

    /// <summary>A plain left press on a task line's title edits it in place. With Ctrl/Shift, or while lines are picked, the press goes on to the box
    /// and the row (picking the line, as before).</summary>
    private void HookTitleEdit(TextBlock title, string taskId, string text)
    {
        title.PointerPressed += (_, e) =>
        {
            var pt = e.GetCurrentPoint(title);
            Trace($"TEMP title pointer {taskId} left={pt.Properties.IsLeftButtonPressed} ro={ReadOnly} int={Interactive}");
            if (!pt.Properties.IsLeftButtonPressed || ReadOnly || !Interactive) return;
            if (Down(VirtualKey.Control) || Down(VirtualKey.Shift) || Down(VirtualKey.Menu)) return;
            if (PageId is { } page && NoteTasks.PicksOn(page).Count > 0) return;
            e.Handled = true;
            Trace($"TEMP title press {taskId} editable");
            BeginTitleEdit(taskId, text, TitleCaretAt(text, pt.Position.X - title.Padding.Left));
        };
        title.Tapped += (_, e) => { if (_titleEditId == taskId) e.Handled = true; };
        title.PointerReleased += (_, e) => { if (_titleEditId == taskId) e.Handled = true; };
    }

    /// <summary>The caret offset in <paramref name="text"/> nearest <paramref name="x"/> DIPs from its left edge, as the title draws it (16 px, the UI
    /// font): each prefix measured, a surrogate pair kept whole.</summary>
    private static int TitleCaretAt(string text, double x)
    {
        if (x <= 0 || text.Length == 0) return 0;
        var probe = new TextBlock { FontSize = 16, FontFamily = Ui.Font, TextWrapping = TextWrapping.NoWrap };
        var best = 0;
        var bestGap = double.MaxValue;
        for (var i = 0; i <= text.Length; i++)
        {
            if (i > 0 && i < text.Length && char.IsLowSurrogate(text[i])) continue;
            probe.Text = text[..i];
            probe.Measure(new global::Windows.Foundation.Size(double.PositiveInfinity, double.PositiveInfinity));
            var gap = Math.Abs(probe.DesiredSize.Width - x);
            if (gap < bestGap) { bestGap = gap; best = i; }
            else if (probe.DesiredSize.Width > x) break;
        }
        return best;
    }

    private void BeginTitleEdit(string taskId, string text, int caret)
    {
        if (_titleEditId is { } open && open != taskId) FinishTitleEdit(open, save: true, refocus: false);
        _titleEditId = taskId;
        _titleEditText = text;
        _titleEditCaret = Math.Clamp(caret, 0, text.Length);
        Render();
    }

    /// <summary>The field over the title being edited (TaskRow puts it where the title's text block goes). A new field each time the box is drawn;
    /// it takes the keyboard with the caret where the last one had it.</summary>
    private TextBox TitleEditor(string taskId, Brush fg)
    {
        var tb = new TextBox
        {
            Text = _titleEditText,
            FontSize = 16, FontFamily = Ui.Font, Foreground = fg,
            Padding = new Thickness(0, 2, 0, 2), Margin = new Thickness(0), BorderThickness = new Thickness(0), MinHeight = 0, MinWidth = 0,
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent), TextWrapping = TextWrapping.NoWrap,
            VerticalAlignment = VerticalAlignment.Top, AcceptsReturn = false, IsSpellCheckEnabled = false,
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
            if (e.Key == VirtualKey.Enter) { e.Handled = true; FinishTitleEdit(taskId, save: true, refocus: true); }
            else if (e.Key == VirtualKey.Escape) { e.Handled = true; FinishTitleEdit(taskId, save: false, refocus: true); }
        };
        tb.LostFocus += (_, _) => tb.DispatcherQueue.TryEnqueue(() =>
        {
            // a field replaced by the next drawing of the box hands over to it; only the current field leaving ends the edit
            if (_titleBox != tb || _titleEditId != taskId || tb.XamlRoot is null) return;
            if (FocusManager.GetFocusedElement(tb.XamlRoot) == tb) return;
            Trace($"TEMP title lost focus to {FocusManager.GetFocusedElement(tb.XamlRoot)?.GetType().Name} -> finish {taskId}");
            FinishTitleEdit(taskId, save: true, refocus: false);
        });
        tb.Loaded += (_, _) =>
        {
            var tries = 0;
            void Take()
            {
                if (_titleBox != tb || _titleEditId != taskId) { Trace($"TEMP title take stale {taskId}"); return; }
                var okf = tb.Focus(FocusState.Programmatic);
                Trace($"TEMP title take {taskId} try={tries} focus={okf} focused={FocusManager.GetFocusedElement(tb.XamlRoot)?.GetType().Name} loaded={tb.IsLoaded} vis={tb.Visibility} en={tb.IsEnabled}");
                if (okf && FocusManager.GetFocusedElement(tb.XamlRoot) == tb)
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

    private void FinishTitleEdit(string taskId, bool save, bool refocus)
    {
        if (_titleEditId != taskId) return;
        Trace($"TEMP title finish {taskId} save={save} | " + Environment.StackTrace.Replace(Environment.NewLine, " | "));
        var text = _titleEditText;
        _titleEditId = null;
        _titleBox = null;
        var before = _source.FindTask(taskId)?.Title ?? "";
        if (save && text.Trim().Length > 0 && text != before) _source.UpdateTask(taskId, new TaskPatch(Title: text));
        Render();
        if (refocus) Focus(FocusState.Programmatic);
    }
}
