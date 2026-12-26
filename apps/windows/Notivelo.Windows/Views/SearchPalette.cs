using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Documents;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Windows.System;

namespace Notivelo.Windows.Views;

/// <summary>The search palette (LOOK 4.12, Apple's Search.swift): a modal 620 wide, title matches from the tree at once, joined by the core's content search
/// (page text, task titles and descriptions) 150 ms after the last key. Enter opens the page or the task.</summary>
internal sealed class SearchPalette
{
    /// <summary><paramref name="Cmd"/>: a command of the Actions group (<see cref="Left9Rules"/>) or "create-task" (the last row, which starts a task from the typed words); <paramref name="Icon"/> is its row icon.</summary>
    private sealed record Hit(bool IsTask, string Id, string Title, string Sub, IReadOnlyList<(string Text, bool Matched)>? Snippet, bool Done = false, string? Cmd = null, string? Icon = null, string? Group = null);

    private readonly ShellHost _h;
    private readonly OverlayHost _o;
    private readonly TextBox _input;
    private readonly StackPanel _list = new();
    private readonly List<Hit> _hits = new();
    private readonly List<Button> _rows = new();
    private readonly DispatcherTimerLite _timer;
    private string _query = "";
    /// <summary>The workspace chips (empty: all workspaces).</summary>
    private IReadOnlyList<string> _ws = Array.Empty<string>();
    private readonly Border _chipsHost = new();
    private int _active;
    private OverlayHost.Layer? _layer;

    public static void Show(ShellHost host, string initial = "") => new SearchPalette(host) { _initial = initial }.Open();

    /// <summary>The palette on screen, if any (Ctrl+K closes it again, as the web's app.palette toggles).</summary>
    private static SearchPalette? _showing;

    /// <summary>Closes the palette when it is open; false when it was not.</summary>
    public static bool CloseIfOpen()
    {
        if (_showing?._layer is not { } l) return false;
        l.Close();
        return true;
    }
    private string _initial = "";

    private Brush B(string k) => ThemeBrushes.Get(k, _o);

    private SearchPalette(ShellHost host)
    {
        _h = host; _o = host.Overlay;
        _timer = new DispatcherTimerLite(150, () => _ = SearchCore());
        _input = new TextBox
        {
            Style = Ui.Style("PlainTextBoxStyle"), PlaceholderText = "Search pages and tasks…", FontSize = 16, BorderThickness = new Thickness(0), Background = new SolidColorBrush(Colors.Transparent),
            VerticalAlignment = VerticalAlignment.Center, Padding = new Thickness(0, 12, 0, 12), CornerRadius = new CornerRadius(0),
        };
        AutomationProperties.SetAutomationId(_input, "search-input");
        AutomationProperties.SetName(_input, "Search");
    }

    private void Open()
    {
        // The chips are remembered on this device; a workspace the account no longer has is dropped (web does the same).
        _ws = AppSettings.SearchWorkspaces.Where(id => _h.Source.Workspaces.Any(w => w.Id == id)).ToList() is { Count: > 0 } kept ? kept : Array.Empty<string>();
        var root = new Grid();
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(52) });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var head = new Grid { Padding = new Thickness(18, 0, 18, 0), ColumnSpacing = 12, BorderBrush = B("Border"), BorderThickness = new Thickness(0, 0, 0, 1) };
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        head.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        head.Children.Add(new Icon("search", 18, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        Grid.SetColumn(_input, 1);
        head.Children.Add(_input);
        root.Children.Add(head);
        DrawChips();
        Grid.SetRow(_chipsHost, 1);
        root.Children.Add(_chipsHost);
        var sv = new ScrollViewer { MaxHeight = 380, Content = _list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Padding = new Thickness(6) };
        Grid.SetRow(sv, 2);
        root.Children.Add(sv);
        var foot = new Border
        {
            BorderBrush = B("Border"), BorderThickness = new Thickness(0, 1, 0, 0), Padding = new Thickness(16, 9, 16, 9),
            Child = Ui.Text(Left9Rules.PaletteHint, 12, B("TextMuted")),
        };
        Grid.SetRow(foot, 3);
        root.Children.Add(foot);
        var card = new Border
        {
            Width = 620, Background = B("BgElevated"), BorderBrush = B("Border"), BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(14), Child = root,
        };
        AutomationProperties.SetAutomationId(card, "search-palette");
        _layer = _o.Show(card, HorizontalAlignment.Center, VerticalAlignment.Top, new Thickness(0, Math.Max(40, _o.XamlRoot.Size.Height * 0.12), 0, 0), closed: () => { _timer.Stop(); if (_showing == this) _showing = null; });
        _showing = this;
        _input.TextChanged += (_, _) => OnText();
        _input.KeyDown += OnKey;
        _input.Loaded += (_, _) => _input.Focus(FocusState.Programmatic);
        Show("");
        if (_initial.Length > 0) _input.Text = _initial;
    }

    /// <summary>The workspace chips under the search box (more than one workspace only): a change searches again.</summary>
    private void DrawChips()
    {
        var row = WorkspaceChips.Row(_h.Source.Workspaces, _ws, ids => { _ws = ids.Count == _h.Source.Workspaces.Count ? Array.Empty<string>() : ids; AppSettings.SearchWorkspaces = _ws; DrawChips(); if (_query.Length > 0) _ = SearchCore(); }, B, "search-ws", _h.Source.WorkspaceLooks);
        _chipsHost.Child = row;
        _chipsHost.Visibility = row is null ? Visibility.Collapsed : Visibility.Visible;
        _chipsHost.Padding = new Thickness(12, 8, 12, 8);
        _chipsHost.BorderBrush = B("Border");
        _chipsHost.BorderThickness = new Thickness(0, 0, 0, 1);
    }

    private void OnKey(object sender, KeyRoutedEventArgs e)
    {
        switch (e.Key)
        {
            case VirtualKey.Down: e.Handled = true; Move(1); break;
            case VirtualKey.Up: e.Handled = true; Move(-1); break;
            case VirtualKey.Enter:
                e.Handled = true;
                if (_active < 0 || _active >= _hits.Count) break;
                var ctrl = Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);
                var hit = _hits[_active];
                if (Left9Rules.EnterTogglesTask(ctrl, hit.IsTask, _h.Source.FindTask(hit.Id)?.Editable ?? true)) ToggleTask(_active); else Choose(hit);
                break;
            // Ctrl+K again closes it (the web's app.palette toggles)
            case VirtualKey.K when Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down):
                e.Handled = true;
                _layer?.Close();
                break;
        }
    }

    private void Move(int d)
    {
        if (_hits.Count == 0) return;
        _active = (_active + d + _hits.Count) % _hits.Count;
        Paint();
    }

    private void Choose(Hit h)
    {
        _layer?.Close();
        if (h.Cmd == "create-task") { var text = h.Title; _o.DispatcherQueue.TryEnqueue(() => _h.OpenQuickAdd(new QuickAddDialog.Seed(Text: text))); return; }
        // a command runs once the palette has closed and the focus is back (the web does the same)
        if (h.Cmd is { } cmd) { _o.DispatcherQueue.TryEnqueue(() => _h.RunCommand(cmd)); return; }
        if (h.IsTask) _h.OpenTask(h.Id); else _h.OpenPage(h.Id);
    }

    /// <summary>Ctrl+Enter on a task: ticked or reopened where it is, the palette staying open; completing one that does not repeat says so with an Undo (the web's toggleTask).</summary>
    private void ToggleTask(int i)
    {
        var h = _hits[i];
        var s = _h.Source;
        var t = s.FindTask(h.Id);
        var done = t?.Done ?? h.Done;
        var was = s.BulkUpdateTasks(new[] { h.Id }, new TaskPatch(Done: !done));
        if (!done && t?.Recurring != true)
            _h.Toast("Task completed", false, was.Count == 0 ? null : () => { foreach (var (id, undo) in was) s.UpdateTask(id, undo); });
        _hits[i] = h with { Done = !done };
        Paint();
    }

    private void OnText()
    {
        _query = _input.Text.Trim();
        if (_query.Length == 0) { _timer.Stop(); Show(""); return; }
        // the device's title matches show at once; the core's answer is added to them
        SetHits(WithActions(Merged(null)));
        _timer.Restart();
    }

    private async Task SearchCore()
    {
        var q = _query;
        var ws = _ws;
        var r = await _h.Source.SearchAllAsync(q, ws);
        if (r is null || q != _query || ws != _ws) return;
        // the title matches stay (the web's palette merges the two; before, the answer replaced them); the highlighted row is kept
        SetHits(WithActions(Merged(r)), keep: true);
    }

    /// <summary>The page and task hits for the typed words: the title matches found on this device (in the picked workspaces), with the core's answer merged in
    /// (<see cref="SearchMergeRules"/>); null: no answer yet.</summary>
    private List<Hit> Merged(SearchOutcome? r)
    {
        var s = _h.Source;
        var pages = s.SearchPages(_query, 8, locked: true).Where(p => SearchMergeRules.InChips(s.WorkspaceOfPage(p.Id), _ws)).ToList();
        // the task list carries no workspace ids: with chips picked the tasks come from the core alone
        var tasks = _ws.Count > 0
            ? new List<SearchTaskRow>()
            : s.GetTaskGroups(TaskViewKind.All).SelectMany(g => g.Tasks).DistinctBy(t => t.Id).Where(t => t.Title.Contains(_query, StringComparison.OrdinalIgnoreCase)).Take(6)
                .Select(t => new SearchTaskRow(t.Id, t.Title, t.DueLabel ?? "", t.Done)).ToList();
        var hits = new List<Hit>();
        foreach (var p in SearchMergeRules.Pages(pages, r?.Pages)) hits.Add(new Hit(false, p.Id, p.Title, p.Sub, p.Snippet));
        foreach (var t in SearchMergeRules.Tasks(tasks, r?.Tasks)) hits.Add(new Hit(true, t.Id, t.Title, t.Sub, null, t.Done));
        return hits;
    }

    private IReadOnlyList<PaletteCommand> Commands() => Left9Rules.Commands(_h.Source.CanEditTree, _h.Place());

    private static Hit CommandHit(PaletteCommand c) => new(false, c.Id, c.Title, c.Keys ?? c.Group, null, Cmd: c.Id, Icon: c.Icon, Group: "Actions");

    /// <summary>The page and task hits, then the commands that match the words, then "Create task" (the web's palette order).</summary>
    private List<Hit> WithActions(List<Hit> hits)
    {
        var all = new List<Hit>(hits);
        all.AddRange(Left9Rules.Match(Commands(), _query).Select(CommandHit));
        all.Add(new Hit(false, "create-task", _query, "", null, Cmd: "create-task", Icon: "plus", Group: ""));
        return all;
    }

    private void Show(string q)
    {
        // no query: the recent pages, then every command
        var hits = _h.Source.RecentPages(6).Select(r => new Hit(false, r.Page.Id, r.Page.Title, r.Where, null, Group: "Recent")).ToList();
        hits.AddRange(Commands().Select(CommandHit));
        SetHits(hits);
    }

    /// <summary><paramref name="keep"/>: the highlighted row stays highlighted if it is still listed (the core's answer arriving must not move it).</summary>
    private void SetHits(List<Hit> hits, bool keep = false)
    {
        var was = keep && _active >= 0 && _active < _hits.Count ? _hits[_active] : null;
        _hits.Clear(); _hits.AddRange(hits);
        _active = was is null ? 0 : Math.Max(0, _hits.FindIndex(h => h.IsTask == was.IsTask && h.Id == was.Id && h.Cmd == was.Cmd));
        Paint();
    }

    private void Paint()
    {
        _list.Children.Clear(); _rows.Clear();
        string? group = null;
        for (var i = 0; i < _hits.Count; i++)
        {
            var h = _hits[i];
            var g = h.Group ?? (h.IsTask ? "Tasks" : "Pages");
            if (g != group)
            {
                group = g;
                if (g.Length > 0) _list.Children.Add(Ui.Text(g.ToUpperInvariant(), 11.5, B("TextMuted"), 600, tracking: 0.04).With(t => t.Margin = new Thickness(12, _list.Children.Count == 0 ? 6 : 12, 0, 4)));
            }
            _list.Children.Add(Row(h, i));
        }
    }

    private Button Row(Hit h, int i)
    {
        var g = new Grid { ColumnSpacing = 10 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.Children.Add(new Icon(h.Icon ?? (h.IsTask ? "circle-check" : "file-text"), 16, B("TextMuted")) { VerticalAlignment = VerticalAlignment.Center });
        var title = Ui.Text(h.Cmd == "create-task" ? "Create task “" + h.Title + "”" : h.Title, 14, h.Done ? B("TextMuted") : B("Text"));
        title.MaxWidth = 300;
        if (h.Done) title.TextDecorations = TextDecorations.Strikethrough;
        Grid.SetColumn(title, 1);
        g.Children.Add(title);
        var sub = new TextBlock { FontSize = 12.5, Foreground = B("TextMuted"), TextTrimming = TextTrimming.CharacterEllipsis, TextWrapping = TextWrapping.NoWrap, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center, FontFamily = Ui.Font };
        if (h.Snippet is { Count: > 0 } runs && !h.IsTask)
        {
            sub.Inlines.Add(new Run { Text = h.Sub + " · " });
            foreach (var (text, matched) in runs)
                sub.Inlines.Add(matched ? new Run { Text = text, FontWeight = new FontWeight(700), Foreground = B("Accent") } : new Run { Text = text });
        }
        else sub.Text = h.Sub;
        Grid.SetColumn(sub, 2);
        g.Children.Add(sub);
        var b = new Button
        {
            Style = Ui.Style("GhostButtonStyle"), Height = 38, Padding = new Thickness(12, 0, 12, 0), CornerRadius = new CornerRadius(8),
            HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = g, IsTabStop = false,
            Background = i == _active ? B("BgHover") : new SolidColorBrush(Colors.Transparent),
        };
        AutomationProperties.SetAutomationId(b, h.Cmd is not null ? "search-command-" + h.Cmd : (h.IsTask ? "search-result-task-" : "search-result-page-") + h.Id);
        AutomationProperties.SetName(b, h.Title);
        b.PointerEntered += (_, _) => { if (_active != i) { _active = i; foreach (var (r, k) in _rows.Select((r, k) => (r, k))) r.Background = k == i ? B("BgHover") : new SolidColorBrush(Colors.Transparent); } };
        b.Click += (_, _) => Choose(h);
        _rows.Add(b);
        return b;
    }
}

/// <summary>A one-shot debounce timer on the UI thread.</summary>
internal sealed class DispatcherTimerLite
{
    private readonly Microsoft.UI.Xaml.DispatcherTimer _t = new();
    public DispatcherTimerLite(int ms, Action fire)
    {
        _t.Interval = TimeSpan.FromMilliseconds(ms);
        _t.Tick += (_, _) => { _t.Stop(); fire(); };
    }
    public void Restart() { _t.Stop(); _t.Start(); }
    public void Stop() => _t.Stop();
}
