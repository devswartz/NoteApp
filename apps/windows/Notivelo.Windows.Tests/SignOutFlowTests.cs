using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>Signing out with unsent changes: send first, ask only when some are left, never sign out on its own then.</summary>
public class SignOutFlowTests
{
    private readonly List<string> _log = new();

    private Task Run(Func<Task<int?>> prepare) =>
        SignOutFlow.Run(prepare, _ => _log.Add("syncing"), n => _log.Add("ask " + n), () => _log.Add("out"));

    [Fact]
    public async Task Signs_out_at_once_when_nothing_is_unsent()
    {
        await Run(() => Task.FromResult<int?>(0));
        Assert.Equal(new[] { "out" }, _log);
    }

    [Fact]
    public async Task Asks_when_changes_are_left_and_does_not_sign_out()
    {
        await Run(() => Task.FromResult<int?>(3));
        Assert.Equal(new[] { "ask 3" }, _log);
    }

    [Fact]
    public async Task Says_it_is_syncing_when_it_takes_a_while_and_ignores_a_second_click()
    {
        var work = new TaskCompletionSource<int?>();
        var first = Run(() => work.Task);
        await Run(() => Task.FromResult<int?>(0));
        Assert.Empty(_log);
        await Task.Delay(SignOutFlow.NoticeAfterMs * 3);
        Assert.Equal(new[] { "syncing" }, _log);
        work.SetResult(0);
        await first;
        Assert.Equal(new[] { "syncing", "out" }, _log);
    }

    [Fact]
    public async Task A_session_that_ended_meanwhile_is_left_alone_and_a_failure_does_not_sign_out()
    {
        await Run(() => Task.FromResult<int?>(null));
        await Assert.ThrowsAsync<InvalidOperationException>(() => Run(() => Task.FromException<int?>(new InvalidOperationException())));
        Assert.Empty(_log);
        await Run(() => Task.FromResult<int?>(0));
        Assert.Equal(new[] { "out" }, _log);
    }
}
