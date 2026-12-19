using System.Text.Json;

using FutoBackups.Core;
using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Service;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.YuccaApi;

namespace FutoBackups.Linux.Cli.Tests;

public sealed partial class OperationCommandTests
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;
    private static TaskCompletionSource Signal() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    private ScheduledHost Service(bool allowServerSelection = false)
    {
        var host = new AccountHost(profile, "test-pc", allowServerSelection, new Random(7), TimeProvider.System, Build);
        var diagnostics = new MachineDiagnostics(profile, (_, _, _) => throw new InvalidOperationException(),
            () => throw new InvalidOperationException(), new Discovery(http));
        return new ScheduledHost(host, "1.2.3",
            _ => Task.FromResult(new StatusResult(true, ServiceState.Active, new HelperStatus(HelperState.Ready), null)),
            new LocalCommands(diagnostics, host, "1.2.3").ExecuteAsync, _ => null);
    }

    private Task OnDispatcherAsync(Func<ScheduledHost, Task> test) => Task.Run(() => Dispatcher.Run(async () =>
    {
        using var service = Service();
        await service.StartAsync(() => { }, Cancellation);
        try
        {
            await test(service);
        }
        finally
        {
            await service.ShutDownAsync(interrupted: true);
        }

        return 0;
    }), Cancellation);

    private static Task<Reply> SendAsync(ScheduledHost service, params string[] args) => SendAsync(service, Cancellation, args);

    private static async Task<Reply> SendAsync(ScheduledHost service, CancellationToken cancellation, params string[] args)
    {
        using var terminal = new TerminalCapture();
        var command = CommandLine.Parse(args);
        Assert.Null(command.Error);
        var code = await service.HandleAsync(command, CommandTerminal.OutputOnly(terminal, cancellation));
        return new Reply(code, terminal.Output.ToString()!, terminal.Error.ToString()!);
    }

    [Fact]
    public async Task LoopbackIsOnlyAllowedWhenTheDaemonHasServerSelectionEnabled()
    {
        var config = Config with { ServerUrl = new Uri("http://127.0.0.1:9090/") };
        profile.Store("system").Save(config);
        await MachineSettings.From(config).SaveAsync(profile);

        using var disabled = Service();
        var error = await Assert.ThrowsAsync<CommandFailure>(() => disabled.StartAsync(() => { }, Cancellation));
        Assert.Equal(2, error.Exit);
        Assert.Equal(0, opened);
        await disabled.ShutDownAsync(interrupted: false);

        using var enabled = Service(allowServerSelection: true);
        await enabled.StartAsync(() => { }, Cancellation);
        try
        {
            Assert.Equal(0, (await SendAsync(enabled, "run")).Exit);
            Assert.Equal(config.ServerUrl, Assert.Single(engine.BackedUp).ServerUrl);
        }
        finally
        {
            await enabled.ShutDownAsync(interrupted: false);
        }
    }

    [Fact]
    public async Task ATickStartsADueBackupAndAManualRunJoinsIt()
    {
        var config = Config with { Schedule = Schedule.Hourly, ScheduleAnchor = DateTimeOffset.Now.AddHours(-3) };
        profile.Store("system").Save(config);
        var started = Signal();
        var release = Signal();
        engine.Backup = async token =>
        {
            started.TrySetResult();
            await release.Task.WaitAsync(token);
            return new RunRecord { Status = BackupStatus.Complete, StartedAt = now, FinishedAt = now.AddMinutes(1) };
        };

        await OnDispatcherAsync(async service =>
        {
            Assert.Empty(engine.BackedUp);
            service.Tick(allowScheduled: true, refreshMachine: true);
            await started.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.False(service.IsIdle);
            var status = await SendAsync(service, "status", "-b", "system", "--json");
            Assert.Equal(2, (await SendAsync(service, "status", "-b", "SYSTEM")).Exit);
            Assert.Equal("running", Assert.Single(status.Result.GetProperty("backups").EnumerateArray()).GetProperty("status").GetString());
            Assert.Equal(7, (await SendAsync(service, "status", "-b", "other")).Exit);
            Assert.Equal(2, (await SendAsync(service, "status", "-b", "system", "-b", "other")).Exit);
            Assert.Equal(0, (await SendAsync(service, "history")).Exit);
            var disconnecting = SendAsync(service, cancel.Token, "run", "--json");
            Assert.False(disconnecting.IsCompleted);
            await cancel.CancelAsync();
            Assert.Equal(9, (await disconnecting.WaitAsync(TimeSpan.FromSeconds(5), Cancellation)).Exit);
            var joining = SendAsync(service, "run", "--json");
            Assert.False(joining.IsCompleted);
            release.SetResult();
            var joined = await joining.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.Equal(0, joined.Exit);
            Assert.Single(engine.BackedUp);
            Assert.Equal(1, opened);
        });
        Assert.Equal(BackupStatus.Complete, Assert.Single(Config.Runs!).Status);
    }

    private (Task Started, TaskCompletionSource Release) HoldRetryableBackup()
    {
        profile.Store("system").Save(Config with { Schedule = Schedule.Hourly, ScheduleAnchor = DateTimeOffset.Now.AddHours(-3) });
        var started = Signal();
        var release = Signal();
        engine.Backup = async token =>
        {
            started.TrySetResult();
            await release.Task.WaitAsync(token);
            return new RunRecord
            {
                StartedAt = DateTimeOffset.Now,
                FinishedAt = DateTimeOffset.Now,
                Status = BackupStatus.Failed,
                FailedBeforeReading = true,
                Message = ConnectionFailure.Unreachable.Message("FUTO Cloud"),
            };
        };
        return (started.Task, release);
    }

    [Fact]
    public async Task UpgradeLetsTheCurrentAttemptFinishWithoutHoldingTheServiceOpenForARetry()
    {
        var (started, release) = HoldRetryableBackup();
        await OnDispatcherAsync(async service =>
        {
            service.Tick(allowScheduled: true, refreshMachine: true);
            await started.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            var joined = SendAsync(service, "run");
            service.Tick(allowScheduled: false, refreshMachine: false);
            await Task.Yield();
            Assert.False(joined.IsCompleted);
            release.SetResult();
            Assert.Equal(9, (await joined.WaitAsync(TimeSpan.FromSeconds(5), Cancellation)).Exit);
            Assert.True(service.IsIdle);
            Assert.Single(engine.BackedUp);
        });
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task AJoinedRetryEndsIndependentlyOfAnInterveningRestore(bool shutdown) => Task.Run(() => Dispatcher.Run(async () =>
    {
        var (started, release) = HoldRetryableBackup();
        var restoring = Signal();
        var finish = new TaskCompletionSource<IReadOnlyList<string>>(TaskCreationOptions.RunContinuationsAsynchronously);
        engine.SnapshotList = [new("abcd0011", "abcd", now, ["/srv"], "host", [], null, null, null)];
        engine.Restore = () =>
        {
            restoring.SetResult();
            return finish.Task;
        };
        using var service = Service();
        await service.StartAsync(() => { }, Cancellation);
        Task? closing = null;
        try
        {
            service.Tick(allowScheduled: true, refreshMachine: true);
            await started.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            var joined = SendAsync(service, "run", "--json");
            var restore = SendAsync(service, "restore", "latest", "--target", root.FullName, "--json");
            release.SetResult();
            await restoring.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.False(joined.IsCompleted);
            if (shutdown) closing = service.ShutDownAsync(interrupted: true);
            else Assert.Equal(0, (await SendAsync(service, "pause")).Exit);

            var reply = await joined.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.DoesNotContain("restoring", reply.Output, StringComparison.Ordinal);
            Assert.Equal(shutdown ? 9 : 1, reply.Exit);
            if (closing is not null) Assert.False(closing.IsCompleted);
            else Assert.Equal("failed", reply.Result.GetProperty("status").GetString());
            Assert.False(restore.IsCompleted);
            if (shutdown) finish.SetCanceled(Cancellation);
            else finish.SetResult(["/srv"]);
            var restored = await restore.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.Equal(shutdown ? 9 : 0, restored.Exit);
            Assert.Equal("restore", restored.Result.GetProperty("kind").GetString());
        }
        finally
        {
            release.TrySetResult();
            finish.TrySetResult([]);
            await (closing ?? service.ShutDownAsync(interrupted: true)).WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
        }

        Assert.Single(engine.BackedUp);
        Assert.Equal(BackupStatus.Failed, Assert.Single(Config.Runs!, run => run.Kind == RunKind.Backup).Status);
        return 0;
    }), Cancellation);

    private void AddBatchTargets()
    {
        var config = Config;
        foreach (var name in new[] { "archive", "work" })
        {
            PrivateStorage.EnsureDirectory(profile.BackupDirectory(name));
            profile.Store(name).Save(config with { RepositoryId = name });
        }
    }

    [Theory]
    [InlineData("archive")]
    [InlineData("work")]
    public async Task CancellingAQueuedBatchLeavesTheBlockingJobAlone(string target)
    {
        var system = Config.RepositoryId;
        AddBatchTargets();
        var started = Signal();
        var release = Signal();
        engine.Backup = async token =>
        {
            started.TrySetResult();
            await release.Task.WaitAsync(token);
            return new RunRecord { Status = BackupStatus.Complete, StartedAt = now, FinishedAt = now.AddMinutes(1) };
        };

        await OnDispatcherAsync(async service =>
        {
            var blocking = SendAsync(service, "run", "-b", "system");
            await started.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            try
            {
                Assert.Equal(0, (await SendAsync(service, "run", "--all", "--detach")).Exit);
                Assert.Equal(0, (await SendAsync(service, "cancel", "-b", target)).Exit);
                Assert.Equal(7, (await SendAsync(service, "cancel", "-b", target)).Exit);
                Assert.False(blocking.IsCompleted);
            }
            finally
            {
                release.TrySetResult();
            }

            Assert.Equal(0, (await blocking.WaitAsync(TimeSpan.FromSeconds(5), Cancellation)).Exit);
            Assert.Equal(0, (await SendAsync(service, "run", "-b", "work").WaitAsync(TimeSpan.FromSeconds(5), Cancellation)).Exit);
            Assert.Equal([system, "work"], engine.BackedUp.Select(config => config.RepositoryId));
        });
    }

    [Theory]
    [InlineData("system")]
    [InlineData("work")]
    public async Task CancellingAnUnfinishedBatchMemberStopsTheRestOfTheBatch(string target)
    {
        var system = Config.RepositoryId;
        AddBatchTargets();
        var started = Signal();
        engine.Backup = async token =>
        {
            if (engine.BackedUp.Count == 2)
            {
                started.SetResult();
                await Task.Delay(Timeout.InfiniteTimeSpan, token);
            }

            return new RunRecord { Status = BackupStatus.Complete, StartedAt = now, FinishedAt = now.AddMinutes(1) };
        };

        await OnDispatcherAsync(async service =>
        {
            var batch = SendAsync(service, "run", "--all", "--json");
            await started.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.Equal(7, (await SendAsync(service, "cancel", "-b", "archive")).Exit);
            Assert.Equal(0, (await SendAsync(service, "cancel", "-b", target)).Exit);

            var reply = await batch.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.Equal(9, reply.Exit);
            Assert.Equal("complete", reply.Result[0].GetProperty("run").GetProperty("status").GetString());
            Assert.Equal("cancelled", reply.Result[1].GetProperty("run").GetProperty("status").GetString());
            Assert.Equal(["archive", system], engine.BackedUp.Select(config => config.RepositoryId));
            Assert.Equal(7, (await SendAsync(service, "cancel", "-b", "work")).Exit);
        });
    }

    [Fact]
    public async Task ADetachedJobSurvivesItsRequestAndCanBeCancelledThroughTheLiveModel()
    {
        var started = Signal();
        var cancelled = Signal();
        engine.Backup = async token =>
        {
            started.TrySetResult();
            using var registration = token.Register(() => cancelled.TrySetResult());
            await Task.Delay(Timeout.InfiniteTimeSpan, token);
            throw new InvalidOperationException();
        };

        await OnDispatcherAsync(async service =>
        {
            var accepted = await SendAsync(service, "run", "--detach", "--json");
            Assert.Equal(0, accepted.Exit);
            Assert.True(accepted.Result.GetBoolean());
            await started.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.False(service.IsIdle);
            Assert.Equal(7, (await SendAsync(service, "cancel", "-b", "other")).Exit);
            Assert.False(cancelled.Task.IsCompleted);
            var joined = SendAsync(service, "run", "--json");
            Assert.Equal(0, (await SendAsync(service, "cancel", "-b", "system")).Exit);
            await cancelled.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.Equal(9, (await joined.WaitAsync(TimeSpan.FromSeconds(5), Cancellation)).Exit);
            Assert.Single(engine.BackedUp);
        });
        Assert.Equal(BackupStatus.Cancelled, Assert.Single(Config.Runs!).Status);
        Assert.Equal(0, awake);
    }

    [Fact]
    public async Task StoppingTheServiceInterruptsADetachedBackupAndReleasesItsSleepHold()
    {
        var entered = Signal();
        engine.Backup = async token =>
        {
            entered.TrySetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, token);
            throw new InvalidOperationException();
        };
        await OnDispatcherAsync(async service =>
        {
            Assert.Equal(0, (await SendAsync(service, "run", "--detach")).Exit);
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.Equal(1, awake);
        });
        Assert.Equal(0, awake);
        Assert.True(engine.Interrupted!());
        Assert.Null(Config.ActiveRunStartedAt);
    }

    [Fact]
    public async Task AFollowSubscriptionEndsForUpgradeWithoutStartingADueJob()
    {
        profile.Store("system").Save(Config with { Schedule = Schedule.Hourly, ScheduleAnchor = DateTimeOffset.Now.AddHours(-3) });
        await OnDispatcherAsync(async service =>
        {
            var follow = SendAsync(service, "status", "--follow", "--json");
            Assert.False(follow.IsCompleted);
            service.Tick(allowScheduled: false, refreshMachine: true);
            var reply = await follow.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.Equal(9, reply.Exit);
            Assert.Single(reply.Documents[0].GetProperty("result").GetProperty("backups").EnumerateArray());
            Assert.Empty(engine.BackedUp);
            Assert.True(service.IsIdle);
        });
    }

    [Fact]
    public async Task ChangesAndLogoutAreVisibleWithoutRestartingTheService()
    {
        await OnDispatcherAsync(async service =>
        {
            Assert.Equal(0, (await SendAsync(service, "pause")).Exit);
            var paused = await SendAsync(service, "status", "--json");
            Assert.True(Assert.Single(paused.Result.GetProperty("backups").EnumerateArray()).GetProperty("paused").GetBoolean());
            Assert.True(Config.SchedulePaused);
            Assert.Equal(0, (await SendAsync(service, "resume")).Exit);
            Assert.False(Config.SchedulePaused);
            Assert.Equal(0, (await SendAsync(service, "logout")).Exit);
            Assert.Equal(3, (await SendAsync(service, "run")).Exit);
            Assert.Empty(engine.BackedUp);
            Assert.Equal(1, opened);
        });
    }

    [Fact]
    public async Task ServiceRestoreUsesTheSelectedSnapshotAndPersistsTheResult()
    {
        realEngine = true;
        var directory = Directory.CreateDirectory(Path.Combine(root.FullName, "restore"));
        await OnDispatcherAsync(async service =>
        {
            var reply = await SendAsync(service, "restore", "latest", "--target", directory.FullName, "--path", "/srv/note.txt", "--json");
            Assert.Equal(0, reply.Exit);
            var file = Assert.Single(reply.Result.GetProperty("restored").EnumerateArray()).GetString();
            Assert.Equal("data", await File.ReadAllTextAsync(file!, Cancellation));
            var args = Assert.Single(invocations, item => item.Arguments[0] == "restore").Arguments;
            Assert.Contains("abc123456:/srv", args);
            var history = await SendAsync(service, "history", "--json");
            Assert.Equal("restore", Assert.Single(history.Result.EnumerateArray()).GetProperty("kind").GetString());
        });
        Assert.Equal(RunKind.Restore, Assert.Single(Config.Runs!).Kind);
    }

    [Fact]
    public async Task DisconnectingTheSocketClientLeavesTheServiceJobRunning()
    {
        profile.Store("system").Save(Config with { Schedule = Schedule.Manual });
        var entered = Signal();
        var release = Signal();
        engine.Backup = async token =>
        {
            entered.TrySetResult();
            await release.Task.WaitAsync(token);
            return new RunRecord { Status = BackupStatus.Complete, StartedAt = now, FinishedAt = now.AddMinutes(1) };
        };
        await using var fixture = new ControlFixture();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        var ready = Signal();
        var run = Task.Run(() => Dispatcher.Run(async () =>
        {
            using var host = Service();
            var daemon = new Daemon(fixture.Server, host, () => ServicePaths.TryAcquire(profile), fixture.Clock, () => "/app",
                message => { if (message == Systemd.Ready) ready.TrySetResult(); }, () => { });
            return await daemon.RunAsync(stop.Token);
        }), Cancellation);
        try
        {
            await ready.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.Null(ProfileLock.TryAcquire(profile));
            var client = fixture.Client.TryExecuteAsync(["run"], CommandTerminal.OutputOnly(fixture.Capture, cancel.Token));
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            await cancel.CancelAsync();
            Assert.Equal(9, await client);
            Assert.Contains("The job may still be running.", fixture.Capture.Error.ToString(), StringComparison.Ordinal);
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
            deadline.CancelAfter(TimeSpan.FromSeconds(5));

            async Task<string?> StatusAsync()
            {
                using var capture = new TerminalCapture();
                var terminal = CommandTerminal.OutputOnly(capture, deadline.Token);
                var exit = await fixture.Client.TryExecuteAsync(["status", "--json"], terminal);
                Assert.Equal(0, exit);
                using var response = JsonDocument.Parse(capture.Output.ToString()!);
                var backups = response.RootElement.GetProperty("result").GetProperty("backups");
                return Assert.Single(backups.EnumerateArray()).GetProperty("status").GetString();
            }

            Assert.Equal("running", await StatusAsync());
            release.TrySetResult();
            string? status;
            while ((status = await StatusAsync()) == "running")
            {
                await Task.Delay(10, deadline.Token);
            }

            Assert.Equal("complete", status);
        }
        finally
        {
            release.TrySetResult();
            await stop.CancelAsync();
            Assert.Equal(0, await run.WaitAsync(TimeSpan.FromSeconds(5), Cancellation));
        }

        Assert.Equal(BackupStatus.Complete, Assert.Single(Config.Runs!).Status);
        Assert.Single(engine.BackedUp);
    }
}
