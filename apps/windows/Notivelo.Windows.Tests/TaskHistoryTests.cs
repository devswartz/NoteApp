using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

public class TaskHistoryTests
{
    private readonly TaskHistory _h = new();
    private readonly List<string> _said = new();

    private TaskStep Record(string name, string scope = "", string? fail = null) =>
        _h.Record(scope, () => { _said.Add("back " + name); return Task.FromResult(fail); }, () => { _said.Add("again " + name); return Task.FromResult<string?>(null); }, e => _said.Add("error " + e));

    [Fact]
    public async Task UndoAndRedoTakeTheStepsInOrder()
    {
        Record("a");
        Record("b");
        await _h.Step("", false)!;
        await _h.Step("", false)!;
        await _h.Step("", true)!;
        Assert.Equal(new[] { "back b", "back a", "again a" }, _said);
        Assert.Null(_h.Step("p1", false));
    }

    [Fact]
    public void AChangeOnAPageIsThatPagesEvenBeforeThePageHasLoaded()
    {
        Record("a", TaskHistory.ScopeOf("p1"));
        Assert.Null(_h.Top(TaskHistory.ScopeOf(null), false));
        Assert.NotNull(_h.Top("p1", false));
    }

    [Fact]
    public async Task ANewChangeDropsRedo()
    {
        Record("a");
        await _h.Step("", false)!;
        Record("b");
        Assert.Null(_h.Top("", true));
    }

    [Fact]
    public async Task AToastsUndoOfAnOlderStepTakesItOutOnce()
    {
        var a = Record("a");
        var b = Record("b");
        await _h.TakeOut(a);
        await _h.TakeOut(a);
        Assert.Equal(new[] { "back a" }, _said);
        Assert.Same(b, _h.Top("", false));
    }

    [Fact]
    public async Task AFailedCallIsSaidAndTheStepGoes()
    {
        Record("a", "p1", "No access");
        await _h.Step("p1", false)!;
        Assert.Equal(new[] { "back a", "error No access" }, _said);
        Assert.Null(_h.Top("p1", true));
    }

    [Fact]
    public async Task OneStepsCallsRunOneAfterAnother()
    {
        var gate = new TaskCompletionSource<string?>();
        _h.Record("", () => gate.Task, () => { _said.Add("again"); return Task.FromResult<string?>(null); }, _ => { });
        var back = _h.Step("", false)!;
        var again = _h.Step("", true)!;
        Assert.Empty(_said);
        gate.SetResult(null);
        await back;
        await again;
        Assert.Equal(new[] { "again" }, _said);
    }

    [Fact]
    public void ForgettingAPageDropsItsSteps()
    {
        Record("a", "p1");
        _h.Forget("p1");
        Assert.Null(_h.Top("p1", false));
    }
}
