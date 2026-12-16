namespace Notivelo.Windows.Text;

/// <summary>The characters a Windows file name can't hold: exactly what <c>Path.GetInvalidFileNameChars()</c> returns on Windows, spelled out so the
/// same names come out on every platform (on Linux that call returns only '\0' and '/').</summary>
public static class FileNameChars
{
    public static readonly char[] Invalid = BuildInvalid();

    private static char[] BuildInvalid()
    {
        var list = new List<char> { '"', '<', '>', '|', '\0' };
        for (var c = (char)1; c < 32; c++) list.Add(c);
        list.AddRange(new[] { ':', '*', '?', '\\', '/' });
        return list.ToArray();
    }

    public static bool IsInvalid(char c) => Array.IndexOf(Invalid, c) >= 0;
}
