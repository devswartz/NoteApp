// The Windows BDD step registry (docs/testing/bdd.md, sections 5 and 8): vocabulary step id -> code that drives the app.
// Empty in phase 1, so every scenario reports pending ("step "app.signed_in_sample" is not implemented on windows").
// The Windows driver (phase 2) fills it, starting with app.signed_in_sample (AppHost.Launch with NOTIVELO_SOURCE=bdd).
#nullable enable

namespace Notivelo.Windows.UiTests.Bdd;

public static class Steps
{
    public static readonly Dictionary<string, Action<BddWorld, string[]>> Registry = new()
    {
    };
}
