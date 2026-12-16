namespace Notivelo.Linux;

/// <summary>A plain event log for the Linux head (CI reads it): NOTIVELO_LOG=path, else stderr. One line per event: time, tag, text.</summary>
public static class LinuxLog
{
    private static readonly object Gate = new();
    private static readonly string? FilePath = Environment.GetEnvironmentVariable("NOTIVELO_LOG") is { Length: > 0 } p ? p : null;

    public static void Write(string tag, string text)
    {
        var line = $"{DateTime.UtcNow:HH:mm:ss.fff} {tag} {text.Replace('\n', ' ').Replace('\r', ' ')}";
        lock (Gate)
        {
            try
            {
                if (FilePath is null) Console.Error.WriteLine(line);
                else File.AppendAllText(FilePath, line + "\n");
            }
            catch (Exception) { }
        }
    }
}
