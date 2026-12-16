using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Input;
using Notivelo.Windows.Controls;
using Notivelo.Windows.Text;
using Windows.Foundation;

namespace Notivelo.Windows.Views;

// Selecting a canvas box as a whole and its clipboard (Apple's box selection: select, copy, cut, paste, duplicate, delete, and the box's context menu).
// A box is selected by pressing its move bar, by Escape inside it, or by pasting / duplicating (the new box); the keys then act on it.
internal sealed partial class PageView
{
    /// <summary>The field ("box:id") of the selected box, or null.</summary>
    private string? _selectedBox;
    private Point? _pasteAt;

    /// <summary>The selected box's field (a test and menu readout).</summary>
    public string? SelectedBox => _selectedBox;

    private string? SelectedId => _selectedBox is { } f && f.StartsWith("box:") ? f["box:".Length..] : null;

    /// <summary>Boxes Ctrl-clicked besides the selected one (the web's box selection, Mac audit #26): copy, cut, duplicate and delete take them all.</summary>
    private readonly List<string> _picked = new();

    private bool IsSelected(string field) => field == _selectedBox || _picked.Contains(field);

    /// <summary>Select a box (null: none); the Ctrl-clicked boxes are let go. The page takes the keyboard so the clipboard keys reach it.</summary>
    private void Select(string? field)
    {
        if (_picked.Count > 0)
        {
            foreach (var p in _picked) if (p != field && _frames.TryGetValue(p, out var pf)) pf.SetSelected(false);
            _picked.Clear();
        }
        if (field == _selectedBox) return;
        FlushNudge();
        if (_selectedBox is { } old && _frames.TryGetValue(old, out var of)) of.SetSelected(false);
        _selectedBox = field is not null && _frames.ContainsKey(field) ? field : null;
        if (_selectedBox is { } now && _frames.TryGetValue(now, out var nf))
        {
            nf.SetSelected(true);
            if (_scroll is { } sv && BoxTextView.Focused is null) { sv.IsTabStop = true; sv.Focus(FocusState.Programmatic); }
        }
    }

    /// <summary>Escape inside a box: it is left, and now selected as a whole (an empty box goes away instead).</summary>
    private void OnBoxEscaped(BoxTextView view)
    {
        var field = _views.FirstOrDefault(kv => ReferenceEquals(kv.Value, view)).Key;
        if (field is null || !_frames.ContainsKey(field) || view.IsEmptyBox) return;
        DispatcherQueue.TryEnqueue(() => Select(field));
    }

    private static bool Down(global::Windows.System.VirtualKey key) =>
        Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(key).HasFlag(global::Windows.UI.Core.CoreVirtualKeyStates.Down);

    private void OnPageKey(object sender, KeyRoutedEventArgs e)
    {
        if (e.Handled || PageId is null || BoxTextView.Focused is not null || e.OriginalSource is Microsoft.UI.Xaml.Controls.TextBox) return;
        var ctrl = Down(global::Windows.System.VirtualKey.Control);
        var shift = Down(global::Windows.System.VirtualKey.Shift);
        if (e.Key == global::Windows.System.VirtualKey.Escape && NoteTasksEscape()) { e.Handled = true; return; }   // a task cut or picks (task model)
        if (_nudgePending is not null && e.Key is not (global::Windows.System.VirtualKey.Left or global::Windows.System.VirtualKey.Right or global::Windows.System.VirtualKey.Up or global::Windows.System.VirtualKey.Down)) FlushNudge();
        // the context-menu key or Shift+F10 opens the selected box's menu at its frame's top left
        if (_selectedBox is { } sb && (e.Key == global::Windows.System.VirtualKey.Application || (shift && e.Key == global::Windows.System.VirtualKey.F10))
            && _frames.TryGetValue(sb, out var fr))
        {
            e.Handled = true;
            Point at;
            try { at = fr.Bar.TransformToVisual(null).TransformPoint(new Point(0, fr.Bar.ActualHeight)); } catch { at = new Point(200, 200); }
            ShowBoxMenu(at);
            return;
        }
        // arrows nudge the selected box (Shift: 1 pt; on a ruled page up and down go a whole line), as the web does
        if (_selectedBox is { } nb && !ctrl && !Down(global::Windows.System.VirtualKey.Menu) && PageId is { } npid && _frames.TryGetValue(nb, out var nf) && nf.CanDrag && nf.Box?.Id is { } nid
            && BoxKeyRules.Nudge(nf.X, nf.Y, e.Key.ToString(), shift, _rules != Notivelo.Windows.Data.RuleLines.None) is { } to)
        {
            e.Handled = true;
            nf.SetGeometry(to.X, to.Y, nf.BoxWidth);
            QueueNudge(npid, nid, to.X, to.Y);
            return;
        }
        // Tab and Shift+Tab move the selection to the next or previous box in reading order (the end of the page leaves the canvas as usual)
        if (_selectedBox is { } tb && !ctrl && e.Key == global::Windows.System.VirtualKey.Tab
            && BoxKeyRules.Adjacent(_frames.Values.Where(x => x.Box?.Field is not null).Select(x => (x.Box!.Field!, x.X, x.Y)), tb, shift ? -1 : 1) is { } adj)
        {
            e.Handled = true;
            Select(adj);
            return;
        }
        // Enter edits the selected box again, the caret at the end (the focus leaves the selection)
        if (_selectedBox is { } eb && !ctrl && !shift && e.Key == global::Windows.System.VirtualKey.Enter && _views.TryGetValue(eb, out var ev) && _frames.TryGetValue(eb, out var ef) && ef.CanDrag)
        {
            e.Handled = true;
            ev.FocusAtEnd();
            return;
        }
        var action = BoxClipboardRules.KeyAction(e.Key.ToString(), ctrl, shift);
        if (action is null) return;
        if (action == "paste") { e.Handled = true; _pasteAt = null; _ = PasteAsync(null); return; }
        if (_selectedBox is null) return;
        e.Handled = true;
        RunBoxAction(action);
    }

    private void RunBoxAction(string action)
    {
        switch (action)
        {
            case "copy": CopySelected(false); break;
            case "cut": CopySelected(true); break;
            case "duplicate": DuplicateSelected(); break;
            case "delete": DeleteSelected(); break;
            case "deselect": Select(null); break;
        }
    }

    private void Fail(string? error) { if (error is not null) Host?.Toast(error, true); }

    /// <summary>The ids of the selected box and the Ctrl-clicked ones (still on the page), in reading order.</summary>
    private IReadOnlyList<string> SelectedIds()
    {
        if (_selectedBox is null) return Array.Empty<string>();
        var fields = _picked.Append(_selectedBox).Where(f => f.StartsWith("box:") && _frames.ContainsKey(f)).Distinct().ToList();
        return fields.Select(f => _frames[f]).OrderBy(f => f.Y).ThenBy(f => f.X).Select(f => f.Box?.Id).OfType<string>().ToList();
    }

    /// <summary>Ctrl-click on a box's move bar: the box joins the selection, or leaves it (the web's boxSelection.toggle; Mac audit #26).</summary>
    private void TogglePick(string field)
    {
        if (!_frames.ContainsKey(field)) return;
        BoxTextView.CloseLinkEditor();
        BoxTextView.Focused?.Unfocus();
        if (_selectedBox is null) { Select(field); return; }
        FlushNudge();
        if (field == _selectedBox)
        {
            // the selected box leaves: the last Ctrl-clicked one takes its place
            var rest = _picked.ToList();
            _picked.Clear();
            if (_frames.TryGetValue(field, out var of)) of.SetSelected(false);
            _selectedBox = null;
            if (rest.Count > 0) { _selectedBox = rest[^1]; _picked.AddRange(rest.Take(rest.Count - 1)); }
        }
        else if (_picked.Remove(field)) { if (_frames.TryGetValue(field, out var pf)) pf.SetSelected(false); }
        else { _picked.Add(field); _frames[field].SetSelected(true); }
        if (_selectedBox is not null && _scroll is { } sv && BoxTextView.Focused is null) { sv.IsTabStop = true; sv.Focus(FocusState.Programmatic); }
    }

    /// <summary>Tab or Shift+Tab a box being typed in didn't use: the next (previous) box in reading order takes the keyboard, at its start (end) (the web's
    /// focusBox; Mac audit #25). False past the last box, so the key goes on to the next control.</summary>
    private bool TabOutOf(BoxTextView view, bool back)
    {
        var field = _views.FirstOrDefault(kv => ReferenceEquals(kv.Value, view)).Key;
        if (field is null || !_frames.ContainsKey(field)) return false;
        var all = _frames.Values.Where(x => x.Box?.Field is not null).Select(x => (x.Box!.Field!, x.X, x.Y));
        if (BoxKeyRules.Adjacent(all, field, back ? -1 : 1) is not { } next || !_views.TryGetValue(next, out var nv) || nv.ReadOnly) return false;
        if (back) nv.FocusAtEnd(); else nv.FocusAtStart();
        return true;
    }

    private void CopySelected(bool cut)
    {
        if (PageId is null || SelectedIds() is not { Count: > 0 } ids) return;
        var clip = _source.BoxClip(PageId, ids);
        if (!clip.Ok) { Fail(clip.Error); return; }
        if (!cut) { BoxClipboard.Set(clip.Value!); Host?.Toast("Box copied"); return; }
        if (!_source.CanEditBoxes(PageId)) return;
        // a cut's first paste moves its tasks; later pastes copy them (the web's clip.cut)
        BoxClipboard.Set(Notivelo.Native.NvCore.BoxClipSetCut(clip.Value!, true));
        var gone = _source.DeleteBoxesWithContent(PageId, ids);
        if (!gone.Ok) { Fail(gone.Error); return; }
        Select(null);
        Host?.Toast("Box cut");
    }

    /// <summary>The boxes again, nudged, with copies of their tasks (Mac audit #3: the copies shared the original tasks).</summary>
    private async void DuplicateSelected()
    {
        if (PageId is not { } pid || !_source.CanEditBoxes(pid) || SelectedIds() is not { Count: > 0 } ids) return;
        var clip = _source.BoxClip(pid, ids);
        if (!clip.Ok) { Fail(clip.Error); return; }
        var map = await _source.CloneClipTasks(pid, clip.Value!);
        if (PageId != pid) return;
        var r = _source.PasteBoxes(pid, clip.Value!, null, null, map);
        if (!r.Ok) { Fail(r.Error); return; }
        SelectNew(r.Value);
        UndoStateChanged?.Invoke();
    }

    private void DeleteSelected()
    {
        if (PageId is null || !_source.CanEditBoxes(PageId) || SelectedIds() is not { Count: > 0 } ids) return;
        // the box's tasks go to the Trash with it (Mac audit #4), and come back with the toast's Undo
        var taskIds = _source.BoxClip(PageId, ids) is { Ok: true } c ? (IReadOnlyList<string>)Notivelo.Native.NvCore.BoxClipTaskIds(c.Value!) : Array.Empty<string>();
        // the web selects the next box (else the previous one) after a delete
        var all = _frames.Values.Where(x => x.Box?.Field is { } f && (f == _selectedBox || !_picked.Contains(f))).Select(x => (x.Box!.Field!, x.X, x.Y)).ToList();
        var next = _selectedBox is { } cur ? BoxKeyRules.Adjacent(all, cur, 1) ?? BoxKeyRules.Adjacent(all, cur, -1) : null;
        var r = _source.DeleteBoxesWithContent(PageId, ids);
        if (!r.Ok) { Fail(r.Error); return; }
        _source.TrashBoxTasks(taskIds);
        var pid = PageId;
        Host?.Toast("Text box deleted", undo: () =>
        {
            if (PageId != pid) return;
            _source.PageUndo(pid, true);
            _source.RestoreBoxTasks(taskIds);
            UndoStateChanged?.Invoke();
        });
        Select(null);
        if (next is not null) DispatcherQueue.TryEnqueue(() => Select(next));
        UndoStateChanged?.Invoke();
    }

    /// <summary>Paste the clipboard's boxes (at a point of the canvas, or nudged from where they were) and select the first new one.</summary>
    private async Task PasteAsync(Point? at)
    {
        if (PageId is null || !_source.CanEditBoxes(PageId)) return;
        var clip = await BoxClipboard.GetAsync();
        if (clip is null)
        {
            // no copied boxes: text, HTML, a picture or tasks go into a new box, where clicked or under the others (the web's pasteText; Mac audit #28)
            if (PageId is null || !ClipboardHasContent()) { if (at is not null) Host?.Toast("There are no boxes to paste"); return; }
            NewBoxAt(at ?? new Point(0, NextImportY() + 12), v => _ = v.PasteAsync(false));
            return;
        }
        // pasted boxes get new tasks, except the first paste of a cut (it moves them; later pastes are copies) (Mac audit #3)
        var pid = PageId;
        var cut = Notivelo.Native.NvCore.BoxClipIsCut(clip);
        var map = cut ? new Dictionary<string, string>() : await _source.CloneClipTasks(pid, clip);
        if (PageId != pid) return;
        var r = _source.PasteBoxes(pid, clip, at?.X, at?.Y, map);
        if (!r.Ok) { Fail(r.Error); return; }
        if (cut) BoxClipboard.Set(Notivelo.Native.NvCore.BoxClipSetCut(clip, false));
        SelectNew(r.Value);
        UndoStateChanged?.Invoke();
    }

    private void SelectNew(IReadOnlyList<string>? ids)
    {
        if (ids is not { Count: > 0 }) return;
        Select("box:" + ids[0]);
    }

    /// <summary>The box's context menu (Cut, Copy, Paste, Duplicate, Delete) at a point in window coordinates.</summary>
    private void ShowBoxMenu(Point at)
    {
        if (Host is null || _selectedBox is null) return;
        // view only (Mac audit #2): Copy and Print
        if (PageId is null || !_source.CanEditBoxes(PageId))
        {
            PopupMenu.Show(Host.Overlay, new List<MenuEntry>
            {
                new("Copy", "copy", () => RunBoxAction("copy"), Hint: "Ctrl+C", Id: "menu-box-copy"),
                new("Print selection", "printer", () => PrintSelectionOnly(), Id: "menu-box-print"),
            }, null, at: at, id: "menu-box");
            return;
        }
        var items = new List<MenuEntry>
        {
            new("Cut", "scissors", () => RunBoxAction("cut"), Hint: "Ctrl+X", Id: "menu-box-cut"),
            new("Copy", "copy", () => RunBoxAction("copy"), Hint: "Ctrl+C", Id: "menu-box-copy"),
            new("Paste", "clipboard-paste", () => { _pasteAt = null; _ = PasteAsync(null); }, Hint: "Ctrl+V", Id: "menu-box-paste"),
            new("Duplicate", "copy-plus", () => RunBoxAction("duplicate"), Hint: "Ctrl+D", Id: "menu-box-duplicate"),
            new("Print selection", "printer", () => PrintSelectionOnly(), Id: "menu-box-print"),
            MenuEntry.Sep(),
            new("Delete", "trash", () => RunBoxAction("delete"), Danger: true, Hint: "Del", Id: "menu-box-delete"),
        };
        PopupMenu.Show(Host.Overlay, items, null, at: at, id: "menu-box");
    }

    /// <summary>A right-click on empty canvas (the web's canvas menu, Mac audit #28): Paste (copied boxes where clicked, or text and pictures as a new box
    /// there) and New text box here.</summary>
    private void OnSurfaceRightTapped(object sender, RightTappedRoutedEventArgs e)
    {
        if (!ReferenceEquals(e.OriginalSource, sender) || PageId is null || Host is null || !_source.CanEditBoxes(PageId)) return;
        e.Handled = true;
        Select(null);
        BoxTextView.CloseLinkEditor();
        BoxTextView.Focused?.Unfocus();
        BoxTextView.LeaveEditing();
        var onCanvas = e.GetPosition((UIElement)sender);
        var at = new Point(Math.Max(onCanvas.X, 0), Math.Max(onCanvas.Y, 0));
        var items = new List<MenuEntry>
        {
            new("Paste", "clipboard-paste", () => _ = PasteAsync(at), Hint: "Ctrl+V", Id: "menu-canvas-paste"),
            new(L10n.CanvasNewTextBoxHere, "plus", () => NewBoxAt(at), Id: "menu-canvas-new-box"),
        };
        PopupMenu.Show(Host.Overlay, items, null, at: e.GetPosition(null), id: "menu-canvas");
    }

    /// <summary>A new box at a point of the canvas (12 pt above it, 360 wide, in front), the keyboard in it; <paramref name="then"/> runs once it has the keyboard.
    /// The same box a click on empty canvas makes.</summary>
    private void NewBoxAt(Point at, Action<BoxTextView>? then = null)
    {
        if (PageId is null || !_source.CanEditBoxes(PageId)) return;
        var front = (_source.GetPage(PageId)?.Boxes.Select(b => b.Z).DefaultIfEmpty(0).Max() ?? 0) + 1;
        var id = _source.CreateBox(PageId, Math.Max(at.X, 0), Notivelo.Windows.Text.PageSettingsRules.BoxY(Math.Max(at.Y - 12, 0), _rules), 360, front);
        if (id is not null) FocusBox("box:" + id, then);
    }

    /// <summary>The page can take a new box now (the person may edit it): the ribbon's Picture and File work with no box being edited.</summary>
    public bool CanAddBox => PageId is not null && _source.CanEditBoxes(PageId);

    /// <summary>The ribbon's Picture or File with no box being edited (the Mac's 2a1d7e32, the web's boxBelow): the file dialog opens first, and what is
    /// picked goes into a new box under the others. Cancelling leaves the page as it was.</summary>
    public async Task PickMediaIntoNewBoxAsync(bool picture)
    {
        if (PageId is not { } pid || !_source.CanEditBoxes(pid)) return;
        List<PickedFile> files;
        try { files = await MediaPicker.PickAsync(picture); }
        catch (Exception) { Host?.Toast(L10n.WindowsMediaPickFailed, true); return; }
        if (files.Count == 0 || PageId != pid) return;
        // the box shows the "once the page has connected" notice itself when uploads can't run yet
        NewBoxAt(new Point(0, NextImportY() + 12), v => _ = v.AddFilesAsync(files));
    }

    /// <summary>Whether the clipboard holds something a box can take (text, HTML, RTF, a picture or files).</summary>
    private static bool ClipboardHasContent()
    {
        try
        {
            var v = global::Windows.ApplicationModel.DataTransfer.Clipboard.GetContent();
            var f = global::Windows.ApplicationModel.DataTransfer.StandardDataFormats.Text;
            return v.Contains(f) || v.Contains(global::Windows.ApplicationModel.DataTransfer.StandardDataFormats.Html) || v.Contains(global::Windows.ApplicationModel.DataTransfer.StandardDataFormats.Rtf)
                || v.Contains(global::Windows.ApplicationModel.DataTransfer.StandardDataFormats.Bitmap) || v.Contains(global::Windows.ApplicationModel.DataTransfer.StandardDataFormats.StorageItems);
        }
        catch (Exception) { return false; }
    }
}

