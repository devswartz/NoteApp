using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>A fact that needs Windows itself (Credential Manager, advapi32): runs on Windows as a plain [Fact], reported as skipped elsewhere (the Linux head's CI).</summary>
public sealed class WindowsFactAttribute : FactAttribute
{
    public WindowsFactAttribute()
    {
        if (!OperatingSystem.IsWindows()) Skip = "Needs Windows (Credential Manager)";
    }
}
