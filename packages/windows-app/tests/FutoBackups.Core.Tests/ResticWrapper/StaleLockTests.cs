using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.ResticWrapper;

[CollectionDefinition(nameof(StaleLockTests), DisableParallelization = true)]
public sealed class StaleLockGroup;

[Collection(nameof(StaleLockTests))]
public sealed class StaleLockTests : ResticRepository
{
    [Fact(Timeout = 60_000)]
    public async Task UnlockRemovesStaleLocks()
    {
        await InitAsync();
        var locks = Path.Combine(Location, "locks");
        var locked = new TaskCompletionSource();
        using var watcher = new FileSystemWatcher(locks) { EnableRaisingEvents = true };
        watcher.Created += (_, _) => locked.TrySetResult();
        using var stop = new CancellationTokenSource();
        var holding = In(ResticCli.Backup()).ToInvocation();
        var running = Runner.RunAsync(holding with { Arguments = [.. holding.Arguments, "--stdin-from-command", "--", Path.Combine(Environment.SystemDirectory, "cmd.exe"), "/d", "/c", "ping -n 30 127.0.0.1"] }, cancellation: stop.Token);
        await locked.Task.WaitAsync(TestContext.Current.CancellationToken);
        await stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => running);
        Assert.NotEmpty(Directory.EnumerateFiles(locks));

        ResticResult result;
        do
        {
            result = await RunAsync(In(ResticCli.Unlock()));
        }
        while (result.ExitCode == ResticExitCode.Success && Directory.EnumerateFiles(locks).Any());

        Assert.Equal(ResticExitCode.Success, result.ExitCode);
        Assert.Empty(Directory.EnumerateFiles(locks));
    }
}
