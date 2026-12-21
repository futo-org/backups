using System.Globalization;
using System.Text.Json.Nodes;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Models;

public class ScheduledRetryTests
{
    private static readonly TimeSpan[] NoWait = [TimeSpan.Zero, TimeSpan.Zero, TimeSpan.Zero, TimeSpan.Zero, TimeSpan.Zero];

    private static RunRecord Unreachable(bool beforeReading = true) => new()
    {
        StartedAt = DateTimeOffset.Now,
        FinishedAt = DateTimeOffset.Now,
        Status = BackupStatus.Failed,
        Message = ConnectionFailure.Unreachable.Message("FUTO Cloud"),
        FailedBeforeReading = beforeReading,
    };

    private static RunRecord Complete() => new() { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Complete };

    private static async Task<AppModel> DueAsync(AppWorld world, IReadOnlyList<TimeSpan>? retryDelays = null)
    {
        var model = await world.SignedInAsync(retryDelays);
        model.UpdateConfig(config => config with { Schedule = Schedule.Hourly, ScheduleAnchor = DateTimeOffset.Now.AddHours(-2), LastRun = null, Runs = [] });
        return model;
    }

    private static Task FinishedAsync(AppModel model)
    {
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.Completion) && model.Completion is not null)
            {
                finished.TrySetResult();
            }
        };
        return finished.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
    }

    private static async Task<string[]> AttemptLinesAsync(RunEntry run)
    {
        var lines = await File.ReadAllLinesAsync(run.SupportLog!, TestContext.Current.CancellationToken);
        return [.. lines.Select(line => JsonNode.Parse(line)!["message"]!.GetValue<string>()).Where(message => message.StartsWith("attempt ", StringComparison.Ordinal))];
    }

    private static Func<Task<AuthInfo>> StreamingAccount => () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1", new Dictionary<string, bool> { [AuthInfo.SupportLogStreaming] = true }));

    private static Task WaitingToRetryAsync(AppModel model)
    {
        var waiting = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.CanBackUpNow) && model.CanBackUpNow && model.Retry is not null)
            {
                waiting.TrySetResult();
            }
        };
        return waiting.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task AScheduledBackupThatCannotReachTheServerTriesAgainAndRecordsOnlyTheBackupThatRan()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ => Task.FromResult(++attempts < 3 ? Unreachable() : Complete());
        var model = await DueAsync(world, NoWait);

        for (var tick = 0; tick < 4; tick++)
        {
            model.Tick();
        }

        Assert.Equal(3, attempts);
        Assert.Equal(BackupStatus.Complete, Assert.Single(model.Config.Runs!).Status);
        Assert.Equal(BackupStatus.Complete, model.Config.LastRun?.Status);
        Assert.Empty(world.Platform.Notices);
        Assert.Null(model.Retry);
    }

    [Fact]
    public async Task ACompletedScheduledRetryKeepsTheFirstAttemptsSnapshotCleanupWarning()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ => Task.FromResult(++attempts == 1
            ? Unreachable() with { SnapshotCleanupWarning = Text.DiskSnapshotCleanupPending }
            : Complete());
        var model = await DueAsync(world, NoWait);

        model.Tick();
        Assert.NotNull(model.Retry);
        Assert.Empty(model.Config.Runs!);
        model.Tick();

        Assert.Equal(2, attempts);
        var run = Assert.Single(model.Config.Runs!);
        Assert.Equal(BackupStatus.Complete, run.Status);
        Assert.Equal(Text.DiskSnapshotCleanupPending, run.Note);
        Assert.Null(model.Retry);
    }

    [Theory]
    [InlineData(false, true, BackupStatus.Failed)]
    [InlineData(true, true, BackupStatus.Incomplete)]
    [InlineData(true, false, BackupStatus.Incomplete)]
    public async Task AFailedOrInterruptedRetryKeepsTheFirstAttemptsCleanupWarning(bool interrupted, bool throws, BackupStatus expected)
    {
        var world = new AppWorld();
        var model = await DueAsync(world, NoWait);
        world.Engine.Backup = _ => Task.FromResult(Unreachable() with { SnapshotCleanupWarning = Text.DiskSnapshotCleanupPending });
        model.Tick();
        Assert.NotNull(model.Retry);

        world.Engine.Backup = _ =>
        {
            if (interrupted) model.MarkShutDownInterrupted();
            return throws
                ? Task.FromException<RunRecord>(new IOException("restic-proxy closed the connection"))
                : Task.FromResult(Complete() with { Status = BackupStatus.Incomplete });
        };
        model.Tick();

        var run = Assert.Single(model.Config.Runs!);
        Assert.Equal(expected, run.Status);
        Assert.Contains(Text.DiskSnapshotCleanupPending, run.Note, StringComparison.Ordinal);
        Assert.Null(model.Retry);
    }

    [Fact]
    public async Task AScheduledBackupThatNeverReachesTheServerIsRecordedOnceWithOneNotification()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ =>
        {
            attempts++;
            return Task.FromResult(Unreachable());
        };
        var model = await DueAsync(world, NoWait);

        var before = DateTimeOffset.Now;
        model.Tick();
        var afterFirst = DateTimeOffset.Now;
        for (var tick = 0; tick < 7; tick++)
        {
            model.Tick();
        }

        Assert.Equal(6, attempts);
        var run = Assert.Single(model.Config.Runs!);
        Assert.Equal(BackupStatus.Failed, run.Status);
        Assert.InRange(run.StartedAt, before, afterFirst);
        Assert.Equal(run.StartedAt, model.Config.LastRun?.StartedAt);
        Assert.Single(world.Platform.Notices);
        Assert.Null(model.Retry);
        Assert.Null(model.Config.ActiveRunStartedAt);
    }

    [Fact]
    public async Task AScheduledBackupThatNeverReachesTheServerKeepsALineForEveryTryInItsSupportLog()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(Unreachable());
        var model = await DueAsync(world, NoWait);
        model.SetSupportMode(2, false, false);
        var finished = FinishedAsync(model);

        for (var tick = 0; tick < 6; tick++)
        {
            model.Tick();
        }

        await finished;

        var attempts = await AttemptLinesAsync(Assert.Single(model.Config.Runs!));
        Assert.Equal(6, attempts.Length);
        Assert.StartsWith("attempt 6 failed (", attempts[^1], StringComparison.Ordinal);
        Assert.EndsWith("), not trying again", attempts[^1], StringComparison.Ordinal);
        Assert.Contains(ConnectionFailure.Unreachable.Message("FUTO Cloud"), attempts[^1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task ASignInTheServerRejectsIsNotTriedAgain()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ =>
        {
            attempts++;
            return Task.FromResult(Unreachable() with { Message = ErrorMessage.SessionExpired });
        };
        var model = await DueAsync(world, NoWait);

        model.Tick();
        model.Tick();

        Assert.Equal(1, attempts);
        Assert.Equal(BackupStatus.Failed, Assert.Single(model.Config.Runs!).Status);
        Assert.Single(world.Platform.Notices);
        Assert.Null(model.Retry);
    }

    [Fact]
    public async Task ALostConnectionAfterReadingRetriesAndCompletesOnce()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ => Task.FromResult(++attempts == 1 ? Unreachable(beforeReading: false) : Complete());
        var model = await DueAsync(world, NoWait);

        model.Tick();
        Assert.NotNull(model.Config.PendingRetry);
        model.Tick();

        Assert.Equal(2, attempts);
        Assert.Equal(BackupStatus.Complete, Assert.Single(model.Config.Runs!).Status);
        Assert.Empty(world.Platform.Notices);
        Assert.Null(model.Config.PendingRetry);
        Assert.Null(model.Retry);
    }

    [Theory]
    [InlineData(ConnectionFailure.Unreachable)]
    [InlineData(ConnectionFailure.Unavailable)]
    public async Task WhileWaitingToTryAgainTheStatusSaysWhenTheNextTryIs(ConnectionFailure failure)
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ =>
        {
            attempts++;
            return Task.FromResult(Unreachable() with { Message = failure.Message("FUTO Cloud") });
        };
        var model = await DueAsync(world);

        var before = DateTimeOffset.Now;
        model.Tick();
        model.Tick();

        Assert.Equal(1, attempts);
        var retry = model.Retry;
        Assert.NotNull(retry);
        var retryAt = retry.At;
        Assert.InRange(retryAt, before.AddMinutes(2), DateTimeOffset.Now.AddMinutes(2));
        Assert.Equal(retryAt, model.NextRun);
        Assert.Equal(failure == ConnectionFailure.Unavailable ? Text.StatusLastBackupFailed : Text.StatusOffline, model.Status.Title);
        Assert.EndsWith(FailureNotice.RetrySentence(retryAt, DateTimeOffset.Now), model.Status.Subtitle);
        Assert.Empty(model.Config.Runs!);
        Assert.Empty(world.Platform.Notices);
        Assert.Null(model.Config.ActiveRunStartedAt);
        Assert.True(model.CanBackUpNow);
    }

    [Fact]
    public async Task LosingPowerDuringAnAttemptKeepsTheRetryTimeVisible()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ =>
        {
            world.Platform.ChangeMachine(new MachineState(false, true, OnMeteredConnection: false, true, []));
            return Task.FromResult(Unreachable());
        };
        var model = await DueAsync(world);
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true } });

        model.Tick();

        Assert.NotNull(model.Retry);
        Assert.Equal(model.Retry.At, model.NextRun);
        Assert.Empty(model.WaitingFor);
        Assert.Null(model.Config.WaitingForConditionsSince);
    }

    [Fact]
    public async Task BackingUpNowWhileWaitingToTryAgainRunsAtOnceAndRecordsOnlyThatBackup()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ => Task.FromResult(++attempts == 1 ? Unreachable() : Complete());
        var model = await DueAsync(world);
        model.Tick();

        model.BackUpNow();
        model.Tick();

        Assert.Equal(2, attempts);
        Assert.Equal(BackupStatus.Complete, Assert.Single(model.Config.Runs!).Status);
        Assert.Empty(world.Platform.Notices);
        Assert.Null(model.Retry);
    }

    [Fact]
    public async Task ReplacingAMissingBackupDiscardsItsPendingRetry()
    {
        const string replacementId = "repo-2";
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(Unreachable());
        world.Engine.SetUp = () =>
        {
            world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository(replacementId, "test-pc", false, "connection-1")]);
            return Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(replacementId));
        };
        var model = await DueAsync(world);
        model.Tick();
        Assert.NotNull(model.Retry);
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        await model.RefreshStorageAsync();
        Assert.True(model.MissingOnService);

        model.StartReplacementBackup();
        Assert.Equal(replacementId, model.Config.RepositoryId);
        Assert.False(model.MissingOnService);
        var replacementRetry = model.Retry;
        model.SetSchedulePaused(true);

        Assert.Null(model.Config.LastRun);
        Assert.Empty(model.Config.Runs!);
        Assert.Null(replacementRetry);
    }

    [Fact]
    public async Task PausingWhileWaitingToTryAgainRecordsTheFailureOnceAndStopsTrying()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ =>
        {
            attempts++;
            return Task.FromResult(Unreachable());
        };
        var model = await DueAsync(world, NoWait);
        model.Tick();

        model.SetSchedulePaused(true);
        model.Tick();
        model.SetSchedulePaused(false);
        model.Tick();

        Assert.Equal(1, attempts);
        Assert.Equal(BackupStatus.Failed, Assert.Single(model.Config.Runs!).Status);
        Assert.Equal(Text.StatusOffline, model.Status.Title);
        Assert.Empty(world.Platform.Notices);
        Assert.Null(model.Retry);
    }

    [Fact]
    public async Task TheTriesOfAScheduledBackupShareOneSupportLogAndUseUpOneSupportRun()
    {
        var world = new AppWorld();
        var attempts = 0;
        var reason = Text.DiskSnapshotHelperMissing;
        var complete = Complete() with { DiskSnapshotFallback = new(reason) };
        world.Engine.Backup = _ => Task.FromResult(++attempts == 1 ? Unreachable() : complete);
        var model = await DueAsync(world, NoWait);
        model.SetSupportMode(2, false, false);
        model.Tick();
        Assert.NotNull(model.Retry);
        var sink = world.Engine.Support;

        var finished = FinishedAsync(model);
        model.Tick();
        await finished;

        Assert.Equal(2, attempts);
        Assert.Same(sink, world.Engine.Support);
        var run = Assert.Single(model.Config.Runs!);
        var log = await File.ReadAllLinesAsync(run.SupportLog!, TestContext.Current.CancellationToken);
        Assert.Contains(log, line => line.Contains("attempt 1 failed before restic read any data", StringComparison.Ordinal));
        Assert.Contains(log, line => line.Contains($"attempt 2 complete ({reason}), not trying again", StringComparison.Ordinal));
        Assert.Equal(2, log.Count(line => line.Contains("\"stream\":\"stdout\"", StringComparison.Ordinal)));
        Assert.Equal(1, model.Config.SupportModeRunsRemaining);
    }

    [Fact]
    public async Task PausingDuringATryEndsTheSupportLogWithThatTry()
    {
        var world = new AppWorld();
        var attempts = 0;
        AppModel? model = null;
        world.Engine.Backup = _ =>
        {
            if (++attempts > 1)
            {
                model!.SetSchedulePaused(true);
            }

            return Task.FromResult(Unreachable());
        };
        model = await DueAsync(world, NoWait);
        model.SetSupportMode(2, false, false);
        model.Tick();
        Assert.NotNull(model.Retry);

        var finished = FinishedAsync(model);
        model.Tick();
        await finished;

        Assert.Equal(2, attempts);
        Assert.Null(model.Retry);
        var lines = await AttemptLinesAsync(Assert.Single(model.Config.Runs!));
        Assert.Equal(2, lines.Length);
        Assert.StartsWith("attempt 2 failed (", lines[1], StringComparison.Ordinal);
        Assert.EndsWith("), not trying again", lines[1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task CancellingATryEndsTheSupportLogWithThatTry()
    {
        var world = new AppWorld();
        var attempts = 0;
        AppModel? model = null;
        world.Engine.Backup = cancellation =>
        {
            if (++attempts == 1) return Task.FromResult(Unreachable());
            model!.Cancel();
            return Task.FromCanceled<RunRecord>(cancellation);
        };
        model = await DueAsync(world, NoWait);
        model.SetSupportMode(2, false, false);
        model.Tick();
        Assert.NotNull(model.Retry);

        var finished = FinishedAsync(model);
        model.Tick();
        await finished;

        Assert.Equal(2, attempts);
        var run = Assert.Single(model.Config.Runs!);
        Assert.Equal(BackupStatus.Cancelled, run.Status);
        var lines = await AttemptLinesAsync(run);
        Assert.Equal(2, lines.Length);
        Assert.StartsWith("attempt 2 ended: ", lines[1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task BackingUpNowWhileWaitingToTryAgainStartsItsOwnSupportLog()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ => Task.FromResult(++attempts == 1 ? Unreachable() : Complete());
        var model = await DueAsync(world);
        model.SetSupportMode(2, false, false);
        model.Tick();
        var waiting = Assert.IsType<SupportLog>(world.Engine.Support);

        var finished = FinishedAsync(model);
        model.BackUpNow();
        await finished;

        var manual = Assert.IsType<SupportLog>(world.Engine.Support);
        Assert.NotEqual(waiting.Path, manual.Path);
        Assert.Equal(BackupStatus.Complete, model.Config.LastRun?.Status);
        Assert.Null(model.Config.SupportModeRunsRemaining);
    }

    [Fact]
    public async Task TurningSupportModeOffWhileWaitingToTryAgainStopsTheSupportLog()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ => Task.FromResult(++attempts == 1 ? Unreachable() : Complete());
        var model = await DueAsync(world, NoWait);
        model.SetSupportMode(2, false, false);
        model.Tick();
        Assert.NotNull(world.Engine.Support);

        model.SetSupportMode(0, false, false);
        model.Tick();

        Assert.Equal(2, attempts);
        Assert.Null(world.Engine.Support);
        Assert.Null(Assert.Single(model.Config.Runs!).SupportLog);
    }

    [Fact]
    public async Task PausingWhileARestoreRunsDuringTheWaitStillStopsTrying()
    {
        var world = new AppWorld();
        var restoring = new TaskCompletionSource<IReadOnlyList<string>>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Backup = _ => Task.FromResult(Unreachable());
        world.Engine.Restore = () => restoring.Task;
        var model = await DueAsync(world);
        model.Tick();
        model.RestoreSnapshot(new Snapshot("snap-1", "snap-1", DateTimeOffset.Parse("2026-11-20T12:00:00Z", CultureInfo.InvariantCulture), [@"C:\Users\test\Documents"], "test-pc", [], null, null, null), @"C:\Users\test\Restored");

        model.SetSchedulePaused(true);

        Assert.Null(model.Retry);
        Assert.Equal(BackupStatus.Failed, Assert.Single(model.Config.Runs!).Status);
        restoring.SetResult([]);
    }

    [Fact]
    public async Task ClosingTheAppWhileWaitingToTryAgainKeepsTheFailureInTheHistoryAndCatchesUpAtTheNextStart()
    {
        var world = new AppWorld();
        var attempts = 0;
        world.Engine.Backup = _ =>
        {
            attempts++;
            return Task.FromResult(Unreachable());
        };
        var model = await DueAsync(world);
        model.Tick();

        await model.ShutDownAsync();
        var next = await world.SignedInAsync();
        next.Tick();

        Assert.Equal(BackupStatus.Failed, Assert.Single(model.Config.Runs!).Status);
        Assert.Null(model.Config.LastRun);
        Assert.Equal(2, attempts);
    }

    [Fact]
    public async Task ASessionThatExpiresWhileWaitingToTryAgainRecordsTheFailureAndNotifiesOnce()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(Unreachable());
        var model = await DueAsync(world);
        model.Tick();
        Assert.NotNull(model.Retry);
        world.Account.Repositories = () => Task.FromException<IReadOnlyList<RemoteRepository>>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));

        await model.RefreshStorageAsync();
        model.Tick();
        model.Tick();

        Assert.True(model.SessionExpired);
        Assert.Null(model.Retry);
        Assert.Equal(BackupStatus.Failed, Assert.Single(model.Config.Runs!).Status);
        Assert.Null(model.Config.LastRun);
        Assert.Equal(Text.NotificationSignedOut, Assert.Single(world.Platform.Notices).Body);
    }

    [Fact]
    public async Task ChangingSupportSettingsDuringATryStartsTheNextTryWithoutTheOldSupportLog()
    {
        var world = new AppWorld();
        var attempts = 0;
        AppModel? model = null;
        world.Engine.Backup = _ =>
        {
            if (++attempts > 1) return Task.FromResult(Complete());
            model!.SetSupportMode(0, false, false);
            return Task.FromResult(Unreachable());
        };
        model = await DueAsync(world, NoWait);
        model.SetSupportMode(2, false, false);
        var waiting = WaitingToRetryAsync(model);
        model.Tick();
        await waiting;

        model.Tick();

        Assert.Equal(2, attempts);
        Assert.Null(world.Engine.Support);
    }

    [Theory]
    [InlineData(ScheduleKind.Manual, false)]
    [InlineData(ScheduleKind.Hourly, true)]
    public async Task ChangingTheScheduleWhileATrySendsItsSupportLogDoesNotTryAgain(ScheduleKind kind, bool paused)
    {
        var world = new AppWorld();
        world.Account.Me = StreamingAccount;
        var upload = new TaskCompletionSource<int>();
        world.Account.BatchReply = () => upload.Task;
        AppModel? model = null;
        world.Engine.Backup = _ =>
        {
            model!.SetSupportMode(0, false, false);
            return Task.FromResult(Unreachable());
        };
        model = await DueAsync(world, NoWait);
        model.SetSupportMode(2, true, false);
        var finished = FinishedAsync(model);
        model.Tick();
        await world.Account.FinalBatchSent.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        model.SetSchedule(new Schedule(kind));
        model.SetSchedulePaused(paused);
        upload.SetResult(200);
        await finished;

        Assert.Null(model.Retry);
        Assert.Equal(BackupStatus.Failed, model.Config.LastRun?.Status);
        Assert.Equal(BackupStatus.Failed, Assert.Single(model.Config.Runs!).Status);
    }

    [Fact]
    public async Task ASessionThatExpiresDuringATryIsNotTriedAgain()
    {
        var world = new AppWorld();
        AppModel? model = null;
        world.Engine.Backup = async _ =>
        {
            await model!.RefreshStorageAsync();
            return Unreachable();
        };
        model = await DueAsync(world, NoWait);
        world.Account.Repositories = () => Task.FromException<IReadOnlyList<RemoteRepository>>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));

        model.Tick();

        Assert.True(model.SessionExpired);
        Assert.Null(model.Retry);
        Assert.Equal(BackupStatus.Failed, Assert.Single(model.Config.Runs!).Status);
    }

    [Fact]
    public async Task ABackupDeletionThatFailsWhileWaitingToTryAgainKeepsTheRetry()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(Unreachable());
        var model = await DueAsync(world);
        model.Tick();
        world.Account.Me = () => Task.FromException<AuthInfo>(new HttpRequestException("server error", null, System.Net.HttpStatusCode.InternalServerError));

        model.StartBackupDeletion();

        Assert.IsType<BackupDeletionState.Failed>(model.BackupDeletion);
        Assert.NotNull(model.Retry);
    }
}
