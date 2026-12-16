using System.Runtime.InteropServices;

namespace Notivelo.Windows.Data;

/// <summary>
/// The old Tauri app's refresh token, read-only (docs/rewrite/final-release-plan.md §5.3). The Tauri app keeps it in Windows Credential Manager through
/// the Rust <c>keyring</c> crate v3 (apps/desktop/src-tauri/src/secure.rs): <c>Entry::new("com.devswartz.notivelo", "noteapp.refreshToken@&lt;server&gt;")</c>.
/// On Windows that crate stores a GENERIC credential whose target name is <c>"{user}.{service}"</c> (keyring-3.6.3 src/windows.rs,
/// <c>WinCredential::new_with_target</c> with no target) and whose blob is the password in UTF-16LE. It is never written or deleted here: the old app may
/// still be running and keeps using it (R5); the native app gets its own sign-in through <c>Core.ImportSession</c> (POST /auth/fork).
/// </summary>
internal static class TauriCredential
{
    public const string Service = "com.devswartz.notivelo";
    public const string Key = "noteapp.refreshToken";

    /// <summary>The Credential Manager target name the Tauri app's keyring entry has for <paramref name="server"/> (no trailing slash, as the Tauri app keeps it).</summary>
    public static string TargetName(string server) => $"{Key}@{server}.{Service}";

    private const uint CRED_TYPE_GENERIC = 1;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL
    {
        public uint Flags;
        public uint Type;
        public IntPtr TargetName;
        public IntPtr Comment;
        public long LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public IntPtr TargetAlias;
        public IntPtr UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credential);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern void CredFree(IntPtr buffer);

    /// <summary>The Tauri app's refresh token for <paramref name="server"/>, or null (none, unreadable, or not UTF-16 text). Never logged.</summary>
    public static string? Read(string server)
    {
        IntPtr p = IntPtr.Zero;
        try
        {
            if (!CredRead(TargetName(server), CRED_TYPE_GENERIC, 0, out p) || p == IntPtr.Zero) return null;
            var c = Marshal.PtrToStructure<CREDENTIAL>(p);
            var size = (int)c.CredentialBlobSize;
            // keyring writes UTF-16LE; an odd size is someone else's data
            if (size == 0 || size % 2 != 0 || c.CredentialBlob == IntPtr.Zero) return null;
            var bytes = new byte[size];
            Marshal.Copy(c.CredentialBlob, bytes, 0, size);
            var token = System.Text.Encoding.Unicode.GetString(bytes);
            Array.Clear(bytes);
            return string.IsNullOrWhiteSpace(token) ? null : token;
        }
        catch (Exception) { return null; }   // no advapi32 credential store (never on Windows 10/11), or a bad entry
        finally { if (p != IntPtr.Zero) CredFree(p); }
    }
}
