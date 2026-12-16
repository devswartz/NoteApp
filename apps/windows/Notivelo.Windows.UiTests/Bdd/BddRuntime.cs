// BDD runtime for Windows (docs/testing/bdd.md, section 9). The generated tests (Bdd/Generated/*.g.cs, made by
// scripts/bdd/gen.mjs, never committed) call BddRuntime.Run once per scenario with the scenario's steps as data.
//
//   1. skip set by the generator ("pending: …" / "known-gap: …") -> skipped with that message;
//   2. a step id missing from Steps.Registry -> skipped "pending: step "<id>" is not implemented on windows";
//      (1 and 2 also append "<Feature> › <Scenario>\t<message>" to $BDD_OUT/windows/skips.tsv for the summary)
//   3. attempt 1 with a fresh BddWorld; on failure a screenshot <feature>--<scenario>--1.png in $BDD_OUT/windows/shots/,
//      then attempt 2 with a fresh world;
//   4. attempt 2 passes -> passed, and "windows\t<Feature> › <Scenario>" is appended to $BDD_OUT/windows/flaky.txt;
//      attempt 2 fails -> fails with attempt 2's error;
//   5. the failure names the step: step 4 "<text>" (<id>): <error>.
#nullable enable
using System.Text;
using Xunit;

namespace Notivelo.Windows.UiTests.Bdd;

/// <summary>One scenario step: the vocabulary id, the step text (for messages) and its arguments.</summary>
public sealed record BddStep(string Id, string Text, params string[] Args);

/// <summary>Per-scenario state. Phase 2 adds the app (AppHost) and the noted values the steps share.</summary>
public sealed class BddWorld : IDisposable
{
    public BddWorld(string feature, string scenario, int attempt)
    {
        Feature = feature;
        Scenario = scenario;
        Attempt = attempt;
    }

    public string Feature { get; }
    public string Scenario { get; }
    public int Attempt { get; }

    /// <summary>Every <c>files.next_pick</c> argument of the scenario, in order: passed to the app at launch (NV_BDD_PICKS), since it takes no settings later.</summary>
    public IReadOnlyList<string> Picks { get; init; } = Array.Empty<string>();

    /// <summary>The app, once the first step (app.signed_in_sample) launched it.</summary>
    internal BddApp? App { get; set; }

    /// <summary>The app, or a clear failure when a step runs before the scenario launched it.</summary>
    internal BddApp RequireApp() => App ?? throw new InvalidOperationException("the app is not running (the scenario has no \"I am signed in with sample data\" before this step)");

    /// <summary>Values noted by one step and checked by a later one (scroll position, widths …).</summary>
    public Dictionary<string, object?> Noted { get; } = new();

    /// <summary>Set by the driver once it has an app; called on failure with the screenshot path.</summary>
    public Action<string>? Screenshot { get; set; }

    /// <summary>Set by the driver; closes the app and removes the scenario's state dir.</summary>
    public Action? Close { get; set; }

    public void Dispose()
    {
        try { Close?.Invoke(); } catch { /* closing must never hide the scenario's own result */ }
        try { App?.Dispose(); } catch { }
    }
}

public static class BddRuntime
{
    public const string Platform = "windows";

    /// <summary>$BDD_OUT/windows (BDD_OUT defaults to ./bdd-out).</summary>
    public static string OutDir =>
        Path.Combine(Environment.GetEnvironmentVariable("BDD_OUT") is { Length: > 0 } o ? o : "bdd-out", Platform);

    /// <summary>The skip message for a scenario before anything is launched, or null to run it.</summary>
    public static string? SkipReason(string? skip, IEnumerable<BddStep> steps)
    {
        if (skip is not null) return skip;
        var missing = steps.FirstOrDefault(s => !Steps.Registry.ContainsKey(s.Id));
        return missing is null ? null : $"pending: step \"{missing.Id}\" is not implemented on {Platform}";
    }

    public static void Run(string feature, string featureName, string scenario, string? skip, BddStep[] steps)
    {
        var reason = SkipReason(skip, steps);
        if (reason is not null)
        {
            // JunitXml.TestLogger writes <skipped/> without the reason: summary.mjs reads it from here.
            Append("skips.tsv", $"{featureName} › {scenario}\t{reason}");
            throw new SkipException(reason);
        }

        var first = Attempt(feature, scenario, steps, 1);
        if (first is null) return;
        var second = Attempt(feature, scenario, steps, 2);
        if (second is null)
        {
            Append("flaky.txt", $"{Platform}\t{featureName} › {scenario}");
            return;
        }
        throw new BddStepFailure(second.Message, first, second);
    }

    /// <summary>Runs the steps once with a fresh world; returns null on success, else the failure.</summary>
    private static BddStepFailure? Attempt(string feature, string scenario, BddStep[] steps, int attempt)
    {
        using var world = new BddWorld(feature, scenario, attempt) { Picks = steps.Where(s => s.Id == "files.next_pick").Select(s => s.Args[0]).ToList() };
        for (var i = 0; i < steps.Length; i++)
        {
            var step = steps[i];
            try
            {
                Steps.Registry[step.Id](world, step.Args);
            }
            catch (Exception e)
            {
                var failure = new BddStepFailure($"step {i + 1} \"{step.Text}\" ({step.Id}): {e.Message}", e);
                Shot(world, $"{Safe(feature)}--{Safe(scenario)}--{attempt}.png");
                return failure;
            }
        }
        return null;
    }

    private static void Shot(BddWorld world, string name)
    {
        if (world.Screenshot is null) return;
        try
        {
            var dir = Path.Combine(OutDir, "shots");
            Directory.CreateDirectory(dir);
            world.Screenshot(Path.Combine(dir, name));
        }
        catch { /* a failed screenshot never replaces the step's error */ }
    }

    private static void Append(string file, string line)
    {
        try
        {
            Directory.CreateDirectory(OutDir);
            File.AppendAllText(Path.Combine(OutDir, file), line + "\n", new UTF8Encoding(false));
        }
        catch { /* reporting only */ }
    }

    /// <summary>File-name-safe text: letters, digits and '-' only.</summary>
    public static string Safe(string s)
    {
        var sb = new StringBuilder(s.Length);
        foreach (var c in s) sb.Append(char.IsAsciiLetterOrDigit(c) ? char.ToLowerInvariant(c) : '-');
        return sb.ToString().Trim('-');
    }
}

/// <summary>A scenario failure that names the step; keeps both attempts' errors.</summary>
public sealed class BddStepFailure : Exception
{
    public BddStepFailure(string message, Exception inner) : base(message, inner) { }

    public BddStepFailure(string message, BddStepFailure first, BddStepFailure second)
        : base($"{message}\n(attempt 1: {first.Message})", second.InnerException) { }
}
