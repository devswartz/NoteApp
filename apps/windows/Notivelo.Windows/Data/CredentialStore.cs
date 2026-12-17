namespace Notivelo.Windows.Data;

/// <summary>The refresh token in the OS credential store, one entry per server. Never written anywhere else. Platform seam: each head implements
/// these (Windows: the Credential Locker, Platform/Windows/CredentialStore.Windows.cs; Linux: the Secret Service).</summary>
internal static partial class CredentialStore
{
    /// <summary>The token for <paramref name="server"/>, or null (none, or the store is unavailable).</summary>
    public static partial string? Read(string server);

    /// <summary>Store the token for <paramref name="server"/>, replacing any. Best effort, never throws.</summary>
    public static partial void Write(string server, string token);

    /// <summary>Remove the token for <paramref name="server"/>. Best effort, never throws.</summary>
    public static partial void Delete(string server);
}
