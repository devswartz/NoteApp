using Microsoft.UI.Xaml;

namespace Notivelo.Windows.Controls;

// left14: Enter on a selected box edits it again with the caret at the end of its text (the web's focusBox(id, 'end')).
internal sealed partial class BoxTextView
{
    /// <summary>Take the keyboard with the caret after the last character.</summary>
    public void FocusAtEnd()
    {
        try
        {
            var n = (uint)_session.ViewRender().View.Text.Length;
            _session.SetViewSelection(n, n);
        }
        catch (Exception e) { Log("focus at end", e); }
        Focus(FocusState.Programmatic);
        Render();
    }
}
