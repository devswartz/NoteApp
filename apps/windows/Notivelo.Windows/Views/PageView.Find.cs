using System.Globalization;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Text;
using Windows.Foundation;

namespace Notivelo.Windows.Views;

// Find in page (Ctrl+F, F3 / Shift+F3; the Mac's PageFind, Mac audit 48): a bar top right over the page that finds text in its boxes, as the browser's find does for the
// web app. Matching ignores case and accents; the matches are painted in their boxes and the current one is scrolled into view. Ctrl+K and Ctrl+Shift+F stay the search
// over every page.
internal sealed partial class PageView
{
    private sealed record FindMatch(BoxTextView View, int Start, int End);

    private bool _findOpen;
    private string _findQuery = "";
    private int _findIndex;
    private List<FindMatch> _findMatches = new();
    private TextBox? _findBox;
    private TextBlock? _findCount;
    private Button? _findPrev, _findNext;
    private bool _findQueued;

    /// <summary>Whether the find bar is open (the shell's F3 and Escape).</summary>
    internal bool FindOpen => _findOpen;

    /// <summary>Ctrl+F: open the bar (or give its field the keyboard again, its text selected).</summary>
    public void ShowFind()
    {
        if (PageId is null) return;
        if (!_findOpen) { _findOpen = true; Rebuild(); }
        FocusFind();
        RefreshFind();
    }

    /// <summary>Done, Escape, or another page: the bar goes and no highlights are left.</summary>
    public void CloseFind()
    {
        if (!_findOpen) return;
        _findOpen = false;
        foreach (var v in _views.Values) v.SetFind(Array.Empty<(int, int)>(), null);
        _findMatches.Clear();
        _findIndex = 0;
        Rebuild();
    }

    /// <summary>Next (F3, Enter) or previous (Shift+F3, Shift+Enter) match, round the page.</summary>
    public void FindStep(int by)
    {
        if (!_findOpen) { ShowFind(); return; }
        if (_findMatches.Count == 0) return;
        _findIndex = (_findIndex + by + _findMatches.Count) % _findMatches.Count;
        ShowCurrentFind(true);
    }

    private void FocusFind()
    {
        if (_findBox is not { } box) return;
        void Go() { box.Focus(FocusState.Keyboard); box.SelectAll(); }
        if (box.IsLoaded) Go(); else { RoutedEventHandler? once = null; once = (_, _) => { box.Loaded -= once; Go(); }; box.Loaded += once; }
    }

    /// <summary>The page changed (or the query did): find again, keeping near the current match. Runs once the boxes have laid out.</summary>
    private void QueueRefreshFind()
    {
        if (!_findOpen || _findQueued) return;
        _findQueued = true;
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => { _findQueued = false; RefreshFind(); });
    }

    private void RefreshFind()
    {
        if (!_findOpen) return;
        var query = _findQuery.Trim().Length == 0 ? "" : _findQuery;
        var found = new List<FindMatch>();
        foreach (var v in OrderedViews())
        {
            var ranges = query.Length == 0 ? new List<(int, int)>() : FindRules.Matches(v.FindableText, query);
            found.AddRange(ranges.Select(r => new FindMatch(v, r.Item1, r.Item2)));
        }
        // views no longer on the page lose their paint
        foreach (var v in _views.Values) if (!found.Any(m => ReferenceEquals(m.View, v))) v.SetFind(Array.Empty<(int, int)>(), null);
        _findMatches = found;
        _findIndex = found.Count == 0 ? 0 : Math.Min(_findIndex, found.Count - 1);
        ShowCurrentFind(false);
    }

    /// <summary>Paint every box's matches with the current one marked, update "2 of 5", and (<paramref name="scroll"/>, or when it is out of view) scroll to it.</summary>
    private void ShowCurrentFind(bool scroll)
    {
        var current = _findMatches.Count > 0 ? _findMatches[_findIndex] : null;
        foreach (var g in _findMatches.GroupBy(m => m.View))
            g.Key.SetFind(g.Select(m => (m.Start, m.End)).ToList(), current is not null && ReferenceEquals(current.View, g.Key) ? (current.Start, current.End) : null);
        UpdateFindCount();
        if (current is null || _scroll?.Content is not UIElement content) return;
        try
        {
            if (current.View.OffsetTop(current.Start) is not { } band) return;
            var y = current.View.TransformToVisual(content).TransformPoint(new Point(0, band.Top)).Y;
            var inView = y >= _scroll.VerticalOffset + 24 && y + band.Height <= _scroll.VerticalOffset + _scroll.ViewportHeight - 24;
            if (scroll ? !inView : !inView && _findQuery.Length > 0) _scroll.ChangeView(null, Math.Max(0, y - _scroll.ViewportHeight / 3), null, true);
        }
        catch (Exception) { /* the box isn't in the tree yet */ }
    }

    private void UpdateFindCount()
    {
        if (_findCount is null) return;
        _findCount.Text = _findQuery.Length == 0 ? "" : _findMatches.Count == 0 ? L10n.FindNoMatches : L10n.FindCount(_findIndex + 1, _findMatches.Count);
        _findCount.Visibility = _findQuery.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        AutomationProperties.SetItemStatus(_findCount, $"matches={_findMatches.Count};current={(_findMatches.Count == 0 ? 0 : _findIndex + 1)}");
        if (_findPrev is not null) _findPrev.IsEnabled = _findMatches.Count > 0;
        if (_findNext is not null) _findNext.IsEnabled = _findMatches.Count > 0;
    }

    /// <summary>The bar over the page (row 1, top right), made again with each build so its brushes follow the theme; the field keeps the keyboard across a rebuild.</summary>
    private void AttachFind(Grid root)
    {
        var hadFocus = _findBox is { } old && old.FocusState != FocusState.Unfocused;
        var selStart = _findBox?.SelectionStart ?? 0; var selLen = _findBox?.SelectionLength ?? 0;
        _findBox = null; _findCount = null; _findPrev = null; _findNext = null;
        if (!_findOpen || PageId is null) return;
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center };
        row.Children.Add(new Icon("search", 14, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        var box = new TextBox
        {
            Style = Ui.Style("PlainTextBoxStyle"), PlaceholderText = L10n.FindInPage, Text = _findQuery, FontSize = 13.5, Width = 180, BorderThickness = new Thickness(0),
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent), VerticalAlignment = VerticalAlignment.Center, Padding = new Thickness(0, 4, 0, 4),
        };
        AutomationProperties.SetAutomationId(box, "find-input");
        AutomationProperties.SetName(box, L10n.FindInPage);
        box.TextChanged += (_, _) => { if (box.Text == _findQuery) return; _findQuery = box.Text; RefreshFind(); };
        box.KeyDown += (_, e) =>
        {
            var shift = Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(global::Windows.System.VirtualKey.Shift).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);
            if (e.Key == global::Windows.System.VirtualKey.Enter) { e.Handled = true; FindStep(shift ? -1 : 1); }
            else if (e.Key == global::Windows.System.VirtualKey.Escape) { e.Handled = true; CloseFind(); }
        };
        _findBox = box;
        row.Children.Add(box);
        var count = Ui.Text("", 12, B("TextMuted"));
        count.VerticalAlignment = VerticalAlignment.Center;
        AutomationProperties.SetAutomationId(count, "find-count");
        _findCount = count;
        row.Children.Add(count);
        Button Step(string icon, string tip, string id, int by)
        {
            var b = Ui.IconButton(icon, 14, 24, 24, tip, 5);
            AutomationProperties.SetAutomationId(b, id);
            b.Click += (_, _) => FindStep(by);
            row.Children.Add(b);
            return b;
        }
        _findPrev = Step("chevron-up", L10n.FindPrevious + " (Shift+F3)", "find-previous", -1);
        _findNext = Step("chevron-down", L10n.FindNext + " (F3)", "find-next", 1);
        var done = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Padding = new Thickness(6, 2, 6, 2), Height = 26, CornerRadius = new CornerRadius(5),
            Content = Ui.Text(L10n.FindDone, 13, B("Accent"), 500),
        };
        AutomationProperties.SetAutomationId(done, "find-done");
        AutomationProperties.SetName(done, L10n.FindDone);
        done.Click += (_, _) => CloseFind();
        row.Children.Add(done);
        var bar = new Border
        {
            Child = row, Height = 36, Padding = new Thickness(10, 0, 6, 0), CornerRadius = new CornerRadius(8), BorderThickness = new Thickness(1),
            Background = B("BgElevated"), BorderBrush = B("Border"), HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top,
            Margin = new Thickness(0, 8, 16, 0), Shadow = new ThemeShadow(), Translation = new System.Numerics.Vector3(0, 0, 16),
        };
        AutomationProperties.SetAutomationId(bar, "find-bar");
        bar.PointerPressed += (_, e) => e.Handled = true;   // a click on the bar isn't a click on the page
        Grid.SetRow(bar, 1);
        Canvas.SetZIndex(bar, 50);
        root.Children.Add(bar);
        UpdateFindCount();
        if (hadFocus)
        {
            RoutedEventHandler? once = null;
            once = (_, _) => { box.Loaded -= once; box.Focus(FocusState.Keyboard); box.Select(Math.Min(selStart, box.Text.Length), Math.Min(selLen, Math.Max(0, box.Text.Length - selStart))); };
            box.Loaded += once;
        }
        QueueRefreshFind();
    }
}
