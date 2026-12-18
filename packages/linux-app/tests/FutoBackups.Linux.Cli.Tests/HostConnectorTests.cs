using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Service;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class HostConnectorTests
{
    [Fact]
    public async Task MissingSocketRunsLocallyUnderExclusiveLock()
    {
        await using var fixture = new ControlFixture();
        var connector = new HostConnector(fixture.Client, () => ServicePaths.TryAcquire(fixture.Profile), fixture.Clock);
        string[] args = ["status", "--wait=0"];
        var exit = await connector.ExecuteAsync(args, CommandLine.Parse(args), fixture.Terminal, async () =>
        {
            await Task.Yield();
            Assert.Null(ServicePaths.TryAcquire(fixture.Profile));
            return 3;
        });
        Assert.Equal(3, exit);
        using var free = ServicePaths.TryAcquire(fixture.Profile);
        Assert.NotNull(free);
        Assert.Empty(fixture.Capture.Error.ToString()!);
    }

    [Fact]
    public async Task ZeroWaitNeverStartsLocalHostUnderContention()
    {
        await using var fixture = new ControlFixture();
        using var held = ServicePaths.TryAcquire(fixture.Profile);
        var connector = new HostConnector(fixture.Client, () => ServicePaths.TryAcquire(fixture.Profile), fixture.Clock);
        string[] args = ["status", "--json", "--wait=0"];
        var exit = await connector.ExecuteAsync(args, CommandLine.Parse(args), fixture.Terminal, () => throw new InvalidOperationException());
        Assert.Equal(5, exit);
        Assert.Contains("\"code\":\"busy\"", fixture.Capture.Output.ToString(), StringComparison.Ordinal);
        Assert.Empty(fixture.Capture.Error.ToString()!);
    }

    [Fact]
    public async Task PollsSocketAgainWhenDaemonAcquiresTheLockDuringWait()
    {
        await using var fixture = new ControlFixture();
        var connector = new HostConnector(fixture.Client, () => null, fixture.Clock);
        string[] args = ["status"];
        var result = connector.ExecuteAsync(args, CommandLine.Parse(args), fixture.Terminal, () => throw new InvalidOperationException());
        await DaemonTests.UntilAsync(() => fixture.Clock.HasTimer(2));
        await fixture.StartAsync((_, _) => Task.FromResult(8));
        fixture.Clock.Advance(2);
        Assert.Equal(8, await result);
        Assert.Equal(1, fixture.Capture.Error.ToString()!.Count(c => c == '\n'));
    }

    [Fact]
    public async Task WaitUsesFractionalBudgetAndReportsContentionOnce()
    {
        await using var fixture = new ControlFixture();
        var connector = new HostConnector(fixture.Client, () => null, fixture.Clock);
        string[] args = ["status", "--wait=2.5", "--json"];
        var result = connector.ExecuteAsync(args, CommandLine.Parse(args), fixture.Terminal, () => throw new InvalidOperationException());
        await DaemonTests.UntilAsync(() => fixture.Clock.HasTimer(2));
        fixture.Clock.Advance(2);
        await DaemonTests.UntilAsync(() => fixture.Clock.HasTimer(0.5));
        fixture.Clock.Advance(0.5);
        Assert.Equal(5, await result);
        Assert.Equal(1, fixture.Capture.Error.ToString()!.Count(c => c == '\n'));
    }
}
