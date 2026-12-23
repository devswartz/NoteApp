using global::Windows.Security.Credentials;

namespace Notivelo.Windows.Data;

/// <summary>Windows: the refresh token in the Windows Credential Locker (PasswordVault), one entry per server.
/// A test run with its own data folder keeps no token: it must not find the PC user's sign-in, nor leave its own behind.</summary>
internal static partial class CredentialStore
{
    private const string Resource = "Notivelo refresh token";

    public static partial string? Read(string server)
    {
        if (AppSettings.TestFolder is not null) return null;
        try
        {
            var vault = new PasswordVault();
            var c = vault.Retrieve(Resource, server);
            c.RetrievePassword();
            return c.Password;
        }
        catch { return null; } // not found (0x80070490) or the locker is unavailable
    }

    public static partial void Write(string server, string token)
    {
        if (AppSettings.TestFolder is not null) return;
        try { new PasswordVault().Add(new PasswordCredential(Resource, server, token)); } catch { }
    }

    public static partial void Delete(string server)
    {
        if (AppSettings.TestFolder is not null) return;
        try
        {
            var vault = new PasswordVault();
            vault.Remove(vault.Retrieve(Resource, server));
        }
        catch { }
    }
}
