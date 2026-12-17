namespace Notivelo.Linux;

/// <summary>Linux file locations (XDG base directories): data in $XDG_DATA_HOME/notivelo (default ~/.local/share/notivelo),
/// cache in $XDG_CACHE_HOME/notivelo (default ~/.cache/notivelo). A Flatpak sets both to the app's own sandbox folders.</summary>
public static class LinuxPaths
{
    private static string Home => Environment.GetEnvironmentVariable("HOME") is { Length: > 0 } h ? h : Path.GetTempPath();

    private static string Xdg(string variable, string fallback) =>
        Environment.GetEnvironmentVariable(variable) is { Length: > 0 } v && Path.IsPathRooted(v) ? v : Path.Combine(Home, fallback);

    public static string DataDir => Ensure(Path.Combine(Xdg("XDG_DATA_HOME", ".local/share"), "notivelo"));
    public static string CacheDir => Ensure(Path.Combine(Xdg("XDG_CACHE_HOME", ".cache"), "notivelo"));

    private static string Ensure(string dir)
    {
        try { Directory.CreateDirectory(dir); } catch (Exception) { }
        return dir;
    }
}
