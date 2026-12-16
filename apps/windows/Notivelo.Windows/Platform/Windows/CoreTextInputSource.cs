namespace Notivelo.Windows.Platform;

/// <summary>Windows: the text input seam over CoreTextEditContext.</summary>
public static partial class TextInput
{
    private static partial ITextInputSource? CreatePlatform(Microsoft.UI.Xaml.UIElement owner, ITextInputClient client) => throw new NotImplementedException("CoreText input seam: in progress");
}
