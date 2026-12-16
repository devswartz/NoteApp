namespace Notivelo.Windows.Data;

/// <summary>The unit tests link <c>Data/AppSettings.cs</c> but not the app's BDD hooks (which need the app's controls): here BDD mode is always off, so
/// settings behave as in a normal run.</summary>
internal static class BddHooks
{
    public static bool On => false;
    public static string? StateDir => null;
}
