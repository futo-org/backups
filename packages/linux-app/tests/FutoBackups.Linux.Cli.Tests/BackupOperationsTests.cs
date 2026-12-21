using FutoBackups.Core;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Tests;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class BackupOperationsTests : IAsyncLifetime
{
    private readonly AppWorld world = new();
    private readonly DateTimeOffset now = new(2026, 12, 18, 15, 10, 0, TimeSpan.Zero);
    private AppModel model = null!;
    private BackupOperations operations = null!;
    private LocalFiles files = null!;

    public async ValueTask InitializeAsync()
    {
        files = new LocalFiles(world.ConfigFile, Path.GetDirectoryName(world.ConfigFile)!);
        world.Platform.Home = "/root";
        world.Platform.Desktop = DesktopPlatform.Linux;
        world.Engine.SnapshotList = [Snapshot("abcd0011", now.AddDays(-1)), Snapshot("abcd2233", now)];
        model = await world.SignedInAsync(retryDelays: [TimeSpan.Zero]);
        model.UpdateConfig(config => config with { Folders = ["/srv"], Excludes = [] });
        operations = new BackupOperations(model, files);
    }

    public async ValueTask DisposeAsync()
    {
        await model.ShutDownAsync();
        Directory.Delete(files.CacheDirectory, recursive: true);
    }

    [Theory]
    [InlineData(BackupStatus.Complete, 0)]
    [InlineData(BackupStatus.Failed, 1)]
    [InlineData(BackupStatus.Incomplete, 1)]
    [InlineData(BackupStatus.Skipped, 1)]
    [InlineData(BackupStatus.Warn, 8)]
    [InlineData(BackupStatus.Cancelled, 9)]
    public async Task RunWaitsForTheEngineAndMapsTheNewRecord(BackupStatus status, int exit)
    {
        var finished = new TaskCompletionSource<RunRecord>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Backup = token => finished.Task.WaitAsync(token);
        var observed = new List<OperationProgress>();
        var running = operations.RunAsync(observed.Add, TestContext.Current.CancellationToken);
        Assert.False(running.IsCompleted);
        Assert.Single(world.Engine.BackedUp);
        world.Engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(0.412), new UploadSpeed()));
        Assert.Contains(new OperationProgress(ActivityPhase.BackingUp, 41.2), observed);
        world.Engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(0.99999), new UploadSpeed()));
        world.Engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(1), new UploadSpeed()));
        Assert.Equal(99.9, observed[^1].Percent);
        Assert.DoesNotContain(observed, item => item.Percent == 100);
        finished.SetResult(new RunRecord { Status = status, StartedAt = now, FinishedAt = now.AddMinutes(2) });

        var result = await running.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.Equal(exit, result.Exit);
        Assert.Equal(status == BackupStatus.Complete ? 1 : 0, observed.Count(item => item.Percent == 100));
        Assert.Equal(status, result.Run.Status);
        Assert.Equal(RunKind.Backup, result.Run.Kind);
        Assert.Equal(result.Run, Assert.Single(operations.History(1)));
        var saved = new ConfigStore(world.ConfigFile).Load("test", "/root", DesktopPlatform.Linux);
        Assert.Equal(status, saved.LastRun!.Status);
        Assert.Null(saved.ActiveRunStartedAt);
    }

    private static Task OnDispatcherAsync(Func<Task> test) => Task.Run(() => Dispatcher.Run(async () =>
    {
        await test();
        return 0;
    }), TestContext.Current.CancellationToken);

    [Theory]
    [InlineData(false, BackupStatus.Complete)]
    [InlineData(true, BackupStatus.Failed)]
    public Task AJoinedScheduledBackupWaitsForItsRetryOrTheScheduleToBePaused(bool pause, BackupStatus expected) =>
        OnDispatcherAsync(async () =>
        {
            model.UpdateConfig(config => config with { Schedule = Schedule.Hourly, ScheduleAnchor = DateTimeOffset.Now.AddHours(-3), LastRun = null, Runs = [] });
            var progress = new List<OperationProgress>();
            Task<CompletedOperation>? joined = null;
            world.Engine.Backup = _ =>
            {
                joined = operations.ObserveRunAsync(progress.Add, TestContext.Current.CancellationToken, CancellationToken.None);
                return Task.FromResult(new RunRecord
                {
                    StartedAt = DateTimeOffset.Now,
                    FinishedAt = DateTimeOffset.Now,
                    Status = BackupStatus.Failed,
                    FailedBeforeReading = true,
                    Message = ConnectionFailure.Unreachable.Message("FUTO Cloud"),
                });
            };
            model.Tick();
            Assert.NotNull(joined);
            Assert.Null(model.Activity);
            Assert.NotNull(model.Retry);
            Assert.Empty(model.Config.Runs!);
            await Task.Yield();
            Assert.False(joined.IsCompleted);

            if (pause) model.SetSchedulePaused(true);
            else
            {
                world.Engine.Backup = _ =>
                {
                    world.Engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(0.5), new UploadSpeed()));
                    return Task.FromResult(new RunRecord { Status = BackupStatus.Complete, StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now });
                };
                model.Tick();
                Assert.Contains(new OperationProgress(ActivityPhase.BackingUp, 50), progress);
            }

            var result = await joined.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
            Assert.Equal(expected, result.Run.Status);
            Assert.Equal(result.Run, Assert.Single(operations.History(1)));
            Assert.Equal(pause ? 1 : 2, world.Engine.BackedUp.Count);
            Assert.Null(model.Retry);
        });

    [Fact]
    public Task CancellationStopsTheRunningBackupAndRecordsIt() => OnDispatcherAsync(async () =>
    {
        using var cancel = new CancellationTokenSource();
        world.Engine.Backup = async token =>
        {
            await Task.Delay(Timeout.InfiniteTimeSpan, token);
            throw new InvalidOperationException();
        };
        var running = operations.RunAsync(_ => { }, cancel.Token);
        var busy = await Assert.ThrowsAsync<CommandFailure>(() => operations.RunAsync(_ => { }, cancel.Token));
        Assert.Equal(5, busy.Exit);
        cancel.Cancel();
        var result = await running.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.Equal(9, result.Exit);
        Assert.Equal(BackupStatus.Cancelled, model.Config.LastRun!.Status);
        Assert.True(model.CanBackUpNow);
    });

    [Fact]
    public async Task RunCannotUseThePreviousResultWhenTheSessionIsGone()
    {
        await operations.RunAsync(_ => { }, TestContext.Current.CancellationToken);
        model.Logout();
        var error = await Assert.ThrowsAsync<CommandFailure>(() => operations.RunAsync(_ => { }, TestContext.Current.CancellationToken));
        Assert.Equal(3, error.Exit);
        Assert.Single(world.Engine.BackedUp);
    }

    [Fact]
    public async Task BrowseAndRestoreResolveTheLatestTimeAndUniquePrefixes()
    {
        var cancellation = TestContext.Current.CancellationToken;
        var roots = await operations.ListAsync("latest", null, cancellation);
        Assert.Equal("/srv", Assert.Single(roots).Path);
        var ambiguous = await Assert.ThrowsAsync<CommandFailure>(() => operations.ListAsync("abcd", null, cancellation));
        Assert.Equal(2, ambiguous.Exit);
        var missing = await Assert.ThrowsAsync<CommandFailure>(() => operations.ListAsync("ffff", null, cancellation));
        Assert.Equal(7, missing.Exit);

        world.Engine.Restore = () => Task.FromResult<IReadOnlyList<string>>(["/restored/srv"]);
        var restored = await operations.RestoreAsync("latest", files.CacheDirectory, [], _ => { }, cancellation);
        Assert.Equal(0, restored.Exit);
        Assert.Equal(["/restored/srv"], restored.Restored);
        Assert.Equal("abcd2233", Assert.Single(world.Engine.FolderRestores).SnapshotId);
        await operations.RestoreAsync("ABCD0", files.CacheDirectory, [], _ => { }, cancellation);
        Assert.Equal("abcd0011", world.Engine.FolderRestores.Last().SnapshotId);
    }

    [Fact]
    public async Task PartialRestoreIncludesOnlyCompletedPathsAndExitsWithWarnings()
    {
        world.Engine.Restore = () => throw new RestoreIncompleteException(new IOException(), ["/done"], null);

        var result = await operations.RestoreAsync("latest", files.CacheDirectory, [], _ => { }, TestContext.Current.CancellationToken);
        Assert.Equal(8, result.Exit);
        Assert.True(result.StoppedEarly);
        Assert.Equal(["/done"], result.Restored);
        Assert.Equal(BackupStatus.Incomplete, result.Run.Status);
    }

    [Fact]
    public async Task CancelledPartialRestoreKeepsTheCompletedPathsAndExitsAsCancelled()
    {
        world.Engine.Restore = () => throw new RestoreIncompleteException(new OperationCanceledException(), ["/done"], null);

        var result = await operations.RestoreAsync("latest", files.CacheDirectory, [], _ => { }, TestContext.Current.CancellationToken);
        Assert.Equal(9, result.Exit);
        Assert.True(result.StoppedEarly);
        Assert.Equal(["/done"], result.Restored);
        Assert.Equal(BackupStatus.Cancelled, result.Run.Status);
    }

    [Fact]
    public async Task CancellingAPendingRefreshStopsTheRequestWithoutUsingThePreviousListing()
    {
        Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
        var previous = model.Snapshots;
        var pending = new TaskCompletionSource<IReadOnlyList<Snapshot>>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.PendingSnapshots.Enqueue(pending);
        using var cancel = new CancellationTokenSource();
        try
        {
            var restoring = operations.RestoreAsync("latest", files.CacheDirectory, [], _ => { }, cancel.Token);
            Assert.Equal(SnapshotsLoad.Loading, model.SnapshotsLoad);
            cancel.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                restoring.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken));
            Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
            Assert.Same(previous, model.Snapshots);
            Assert.Empty(world.Engine.FolderRestores);
        }
        finally
        {
            pending.TrySetResult([]);
        }
    }

    [Fact]
    public async Task FailedRefreshDoesNotFallBackToAnOldListing()
    {
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(new IOException()));
        var error = await Assert.ThrowsAsync<CommandFailure>(() =>
            operations.RestoreAsync("latest", files.CacheDirectory, [], _ => { }, TestContext.Current.CancellationToken));
        Assert.Equal(1, error.Exit);
        Assert.Empty(world.Engine.FolderRestores);
    }

    [Theory]
    [InlineData("relative")]
    [InlineData("/srv/../private")]
    [InlineData("/srv/./notes")]
    public async Task InvalidRestoreSelectionsNeverBecomeWholeSnapshotRestores(string path)
    {
        var error = await Assert.ThrowsAsync<CommandFailure>(() =>
            operations.RestoreAsync("latest", files.CacheDirectory, [path], _ => { }, TestContext.Current.CancellationToken));
        Assert.Equal(2, error.Exit);
        Assert.Empty(world.Engine.FolderRestores);
        Assert.Empty(world.Engine.SelectionRestores);
    }

    [Fact]
    public async Task FolderAndExclusionChangesValidateAllArgumentsBeforeEditing()
    {
        await Assert.ThrowsAsync<CommandFailure>(() => operations.AddFoldersAsync(["/other", "relative"]));
        Assert.Equal(["/srv"], model.Config.Folders);
        await operations.AddFoldersAsync(["/other"]);
        Assert.Throws<CommandFailure>(() => operations.RemoveFolders(["/srv", "/other"]));
        Assert.Equal(["/srv", "/other"], model.Config.Folders);
        operations.RemoveFolders(["/other"]);
        await Assert.ThrowsAsync<CommandFailure>(() => operations.AddExclusionsAsync(["*.bak", "/srv"]));
        Assert.Empty(model.Config.Excludes);
        await operations.AddExclusionsAsync(["*.bak", "/srv/cache/"]);
        Assert.Throws<CommandFailure>(() => operations.RemoveExclusions(["*.bak", "missing"]));
        Assert.Equal(["*.bak", "/srv/cache"], model.Config.Excludes);
        operations.RemoveExclusions(["/srv/cache/"]);
        operations.RestoreExcludes();
        Assert.True(model.HasAllDefaultExclusions);
        Assert.Contains("*.bak", model.Config.Excludes);
    }

    [Fact]
    public async Task RetentionRequiresConfirmationBeforeDeletingMoreAndRespectsWriteOnce()
    {
        var requested = RetentionPreset.Days15.Retention();
        var error = await Assert.ThrowsAsync<CommandFailure>(() => operations.SetRetentionAsync(requested, _ => Task.FromResult(false)));
        Assert.Equal(4, error.Exit);
        Assert.Equal(SnapshotRetention.Standard, model.Config.SnapshotRetention);
        await operations.SetRetentionAsync(requested, _ => Task.FromResult(true));
        Assert.Equal(requested, model.Config.SnapshotRetention);
        await operations.SetRetentionAsync(SnapshotRetention.KeepAll, _ => throw new InvalidOperationException());
        model.UpdateConfig(config => config with { WriteOnce = true });
        await Assert.ThrowsAsync<CommandFailure>(() => operations.SetRetentionAsync(requested, _ => Task.FromResult(true)));
        Assert.Equal(SnapshotRetention.KeepAll, model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task VerifyingNeverImportsOrChangesAKeyAndRevealChecksTheOwner()
    {
        var before = model.Config;
        await operations.VerifyKeyAsync(string.Join(' ', RepositoryKeys.DisplayLines(EngineFixture.MasterKey)));
        var mismatch = await Assert.ThrowsAsync<CommandFailure>(() => operations.VerifyKeyAsync("not my key"));
        Assert.Equal(1, mismatch.Exit);
        Assert.Same(before, model.Config);
        Assert.Empty(world.Engine.Imports);
        Assert.Equal(0, world.Platform.OwnerChecks);
        Assert.Equal(EngineFixture.MasterKey, await operations.RevealKeyAsync());
        Assert.Equal(1, world.Platform.OwnerChecks);
    }

    [Fact]
    public void LogsOnlyListReportsForThisInstance()
    {
        Assert.Empty(operations.SupportLogs());
        Directory.CreateDirectory(files.SupportLogDirectory);
        var report = Path.Combine(files.SupportLogDirectory, "job.ndjson");
        File.WriteAllText(report, "private log");
        File.WriteAllText(Path.Combine(files.SupportLogDirectory, "other.txt"), "other");
        Assert.Equal([report], operations.SupportLogs());
    }

    private static Snapshot Snapshot(string id, DateTimeOffset time) =>
        new(id, id[..4], time, ["/srv"], "host", [], null, null, null);
}
