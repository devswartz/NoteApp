using System.Runtime.InteropServices;

namespace Notivelo.Linux;

/// <summary>The app's fonts. Segoe UI (the shared XAML's UiFont and the editor's text font) is not redistributable; Selawik is its
/// metric-compatible open replacement and ships in the app folder (Fonts/). Before Skia first touches fontconfig this writes a fontconfig file
/// that includes the system configuration, adds the app's font folder and aliases the Windows family names, and points FONTCONFIG_FILE at it,
/// so Uno's XAML text and the RichTextKit layout resolve "Segoe UI" to Selawik without any system font install.</summary>
public static class Fonts
{
    /// <summary>Windows family name -> Linux family preference list.</summary>
    public static readonly (string Windows, string[] Linux)[] Aliases =
    {
        ("Segoe UI", new[] { "Selawik", "Noto Sans", "DejaVu Sans" }),
        ("Segoe UI Variable", new[] { "Selawik", "Noto Sans", "DejaVu Sans" }),
        ("Segoe UI Semibold", new[] { "Selawik Semibold", "Selawik" }),
        ("Cascadia Mono", new[] { "Noto Sans Mono", "DejaVu Sans Mono", "Liberation Mono" }),
        ("Consolas", new[] { "Noto Sans Mono", "DejaVu Sans Mono", "Liberation Mono" }),
        ("Segoe UI Emoji", new[] { "Noto Color Emoji" }),
        ("Segoe UI Symbol", new[] { "Noto Sans Symbols", "Noto Sans Symbols2", "DejaVu Sans" }),
    };

    public static string FontDir => Path.Combine(AppContext.BaseDirectory, "Fonts");

    /// <summary>Call first thing in Main. Leaves a FONTCONFIG_FILE the user set alone.</summary>
    public static void Configure()
    {
        try
        {
            if (Environment.GetEnvironmentVariable("FONTCONFIG_FILE") is { Length: > 0 }) return;
            var conf = Path.Combine(LinuxPaths.CacheDir, "fonts.conf");
            var sb = new System.Text.StringBuilder();
            sb.AppendLine("<?xml version=\"1.0\"?>");
            sb.AppendLine("<!DOCTYPE fontconfig SYSTEM \"fonts.dtd\">");
            sb.AppendLine("<fontconfig>");
            sb.AppendLine("  <include ignore_missing=\"yes\">/etc/fonts/fonts.conf</include>");
            sb.AppendLine($"  <dir>{Esc(FontDir)}</dir>");
            sb.AppendLine($"  <cachedir>{Esc(Path.Combine(LinuxPaths.CacheDir, "fontconfig"))}</cachedir>");
            foreach (var (win, linux) in Aliases)
            {
                sb.Append($"  <alias binding=\"same\"><family>{Esc(win)}</family><prefer>");
                foreach (var f in linux) sb.Append($"<family>{Esc(f)}</family>");
                sb.AppendLine("</prefer></alias>");
            }
            sb.AppendLine("</fontconfig>");
            File.WriteAllText(conf, sb.ToString());
            // .NET keeps its own copy of the environment on Unix: fontconfig (native) only sees a real setenv
            setenv("FONTCONFIG_FILE", conf, 1);
            Environment.SetEnvironmentVariable("FONTCONFIG_FILE", conf);
            LinuxLog.Write("FONTS", $"fontconfig {conf}, app fonts: {string.Join(", ", Directory.Exists(FontDir) ? Directory.GetFiles(FontDir).Select(Path.GetFileName) : Array.Empty<string?>())}");
        }
        catch (Exception e) { LinuxLog.Write("FONTS", "fontconfig setup failed: " + e.Message); }
    }

    private static string Esc(string s) => System.Security.SecurityElement.Escape(s) ?? s;

    [DllImport("libc", SetLastError = true)]
    private static extern int setenv(string name, string value, int overwrite);
}
