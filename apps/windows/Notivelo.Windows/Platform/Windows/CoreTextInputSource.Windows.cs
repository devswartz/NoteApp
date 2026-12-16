using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;
using Windows.Foundation;
using Windows.UI.Text;
using Windows.UI.Text.Core;

namespace Notivelo.Windows.Platform;

/// <summary>Windows: the text input seam over CoreTextEditContext.</summary>
public static partial class TextInput
{
    private static partial ITextInputSource? CreatePlatform(UIElement owner, ITextInputClient client) => CoreTextInputSource.Create(owner, client);
}

/// <summary>One CoreTextEditContext per editor: its events go one-to-one to the client, the client's Notify* one-to-one to it. Layout bounds come
/// back from the client in control DIPs and go to the text services in physical screen pixels.</summary>
internal sealed class CoreTextInputSource : ITextInputSource
{
    private readonly CoreTextEditContext _ctx;
    private readonly UIElement _owner;
    private readonly ITextInputClient _client;

    private CoreTextInputSource(CoreTextEditContext ctx, UIElement owner, ITextInputClient client)
    {
        _ctx = ctx; _owner = owner; _client = client;
        ctx.InputScope = CoreTextInputScope.Text;
        ctx.InputPaneDisplayPolicy = CoreTextInputPaneDisplayPolicy.Automatic;
        ctx.TextRequested += (_, a) => a.Request.Text = _client.InputText(Of(a.Request.Range));
        ctx.SelectionRequested += (_, a) => { if (_client.InputSelection() is { } s) a.Request.Selection = To(s); };
        ctx.SelectionUpdating += (_, a) => a.Result = _client.UpdateSelection(Of(a.Selection)) == TextInputResult.Succeeded ? CoreTextSelectionUpdatingResult.Succeeded : CoreTextSelectionUpdatingResult.Failed;
        ctx.TextUpdating += (_, a) => a.Result = _client.UpdateText(Of(a.Range), a.Text ?? "", Of(a.NewSelection)) == TextInputResult.Succeeded ? CoreTextTextUpdatingResult.Succeeded : CoreTextTextUpdatingResult.Failed;
        ctx.FormatUpdating += (_, a) => OnFormatUpdating(a);
        ctx.LayoutRequested += (_, a) => OnLayoutRequested(a);
        ctx.CompositionStarted += (_, _) => _client.CompositionStarted();
        ctx.CompositionCompleted += (_, _) => _client.CompositionCompleted();
        ctx.FocusRemoved += (_, _) => _client.FocusRemoved();
    }

    /// <summary>The edit context for <paramref name="owner"/>; throws when the text services aren't there (the caller falls back to key characters).</summary>
    public static CoreTextInputSource Create(UIElement owner, ITextInputClient client) =>
        new(CoreTextServicesManager.GetForCurrentView().CreateEditContext(), owner, client);

    private static TextRange Of(CoreTextRange r) => new(r.StartCaretPosition, r.EndCaretPosition);
    private static CoreTextRange To(TextRange r) => new() { StartCaretPosition = r.Start, EndCaretPosition = r.End };

    private void OnFormatUpdating(CoreTextFormatUpdatingEventArgs a)
    {
        var type = a.UnderlineType ?? UnderlineType.None;
        var underline = type == UnderlineType.None ? ImeUnderline.None : type == UnderlineType.Dotted ? ImeUnderline.Dotted : ImeUnderline.Solid;
        var thick = a.Reason is CoreTextFormatUpdatingReason.CompositionTargetConverted or CoreTextFormatUpdatingReason.CompositionTargetUnconverted;
        if (_client.UpdateFormat(Of(a.Range), underline, thick) == TextInputResult.Succeeded) a.Result = CoreTextFormatUpdatingResult.Succeeded;
    }

    private void OnLayoutRequested(CoreTextLayoutRequestedEventArgs a)
    {
        if (_client.InputLayout(Of(a.Request.Range)) is not { } l) return;
        a.Request.LayoutBounds.TextBounds = ToScreen(l.TextBounds);
        a.Request.LayoutBounds.ControlBounds = ToScreen(l.ControlBounds);
    }

    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hwnd, ref POINT p);
    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X, Y; }

    /// <summary>Control DIPs to physical screen pixels (what the edit context wants).</summary>
    private Rect ToScreen(Rect r)
    {
        var scale = _owner.XamlRoot?.RasterizationScale ?? 1.0;
        var tl = _owner.TransformToVisual(null).TransformPoint(new Point(r.X, r.Y));
        var origin = new POINT();
        var hwnd = Notivelo.Windows.Controls.BoxTextView.WindowHandle;
        if (hwnd != IntPtr.Zero) ClientToScreen(hwnd, ref origin);
        return new Rect(origin.X + tl.X * scale, origin.Y + tl.Y * scale, r.Width * scale, r.Height * scale);
    }

    public void NotifyFocusEnter() => _ctx.NotifyFocusEnter();
    public void NotifyFocusLeave() => _ctx.NotifyFocusLeave();
    public void NotifyTextChanged(int start, int oldEnd, int newLength, TextRange selection) =>
        _ctx.NotifyTextChanged(new CoreTextRange { StartCaretPosition = start, EndCaretPosition = oldEnd }, newLength, To(selection));
    public void NotifySelectionChanged(TextRange selection) => _ctx.NotifySelectionChanged(To(selection));
    public void NotifyLayoutChanged() => _ctx.NotifyLayoutChanged();
    public void Dispose() { }
}
