using System.Text.Json;

using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Engine;

public class BothDestinationsEngineTests
{
    private static readonly string Summary = """{"message_type":"summary","files_new":3,"data_added":1200,"total_files_processed":10,"total_bytes_processed":5000,"snapshot_id":"abc123"}""";

    internal static readonly ResticResult Success = new(0, string.Empty, string.Empty);

    private static readonly AppConfig Together = EngineFixture.Both with { DestinationOrder = DestinationOrder.Together };

    internal static EngineFixture BothFixture(Func<ResticInvocation, Task<ResticResult>>? backup = null, Func<EngineEnvironment, EngineEnvironment>? configure = null)
    {
        var fixture = new EngineFixture(configure: configure);
        fixture.Secrets.Set(SecretKey.S3SecretAccessKey, "s3-secret");
        fixture.Restic.Handler = async (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                var result = backup is null ? Success : await backup(invocation);
                if (result.ExitCode != 0) return result;
                onLine!(Summary);
            }

            return new ResticResult(0, invocation.Arguments[0] == "stats" ? """{"total_size":4242}""" : string.Empty, string.Empty);
        };
        return fixture;
    }

    internal static bool IsS3(ResticInvocation invocation) => invocation.Environment.TryGetValue("RESTIC_REPOSITORY", out var repository) && repository.StartsWith("s3:", StringComparison.Ordinal);

    internal static IEnumerable<ResticInvocation> Backups(EngineFixture fixture) => fixture.Restic.Invocations.Where(invocation => invocation.Arguments[0] == "backup");

    internal static string? ArgumentAfter(ResticInvocation invocation, string flag)
    {
        var index = invocation.Arguments.ToList().IndexOf(flag);
        return index < 0 ? null : invocation.Arguments[index + 1];
    }

    [Fact]
    public async Task ARunToBothDestinationsRunsTwoResticProcessesAtOnce()
    {
        var started = 0;
        var bothRunning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fixture = BothFixture(async _ =>
        {
            if (Interlocked.Increment(ref started) == 2)
            {
                bothRunning.SetResult();
            }

            await bothRunning.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            return Success;
        });
        var activities = new List<(BackupDestination, EngineActivity)>();

        var run = await fixture.Engine.BackupAsync(Together, (destination, activity) =>
        {
            lock (activities)
            {
                activities.Add((destination, activity));
            }
        }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], run.Destinations.Select(result => result.Destination));
        Assert.All(run.Destinations, result => Assert.Equal(BackupStatus.Complete, result.Record.Status));
        Assert.Equal([false, true], Backups(fixture).Select(IsS3).Order());
        Assert.Equal("s3:https://s3.example.com/bucket/backups/s3-repo", Backups(fixture).Single(IsS3).Environment["RESTIC_REPOSITORY"]);
        Assert.Equal(1, fixture.Proxy.Started);
        Assert.Contains(activities, entry => entry is (BackupDestination.Futo, EngineActivity.Preparing));
        Assert.Contains(activities, entry => entry is (BackupDestination.S3, EngineActivity.Preparing));
        Assert.False(fixture.Engine.IsRunning);
    }

    [Fact]
    public async Task ARunSignedOutOfFutoBacksUpOnlyToS3WhileTheTokenIsStillStored()
    {
        var fixture = BothFixture();

        var run = await fixture.Engine.BackupAsync(EngineFixture.Both with { SignedOutOfFuto = true }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.NotNull(fixture.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal([BackupDestination.S3], run.Destinations.Select(result => result.Destination));
        Assert.All(Backups(fixture), invocation => Assert.True(IsS3(invocation)));
    }

    [Fact]
    public async Task OneDestinationFailingLeavesTheOthersResultComplete()
    {
        var fixture = BothFixture(invocation => Task.FromResult(IsS3(invocation) ? new ResticResult(1, string.Empty, "Fatal: unable to open repository") : Success));

        var finished = new List<BackupDestination>();

        var run = await fixture.Engine.BackupAsync(Together, (destination, activity) =>
        {
            if (activity is not EngineActivity.Done) return;
            lock (finished)
            {
                finished.Add(destination);
            }
        }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], finished.Order());
        var futo = run.For(BackupDestination.Futo)!;
        var s3 = run.For(BackupDestination.S3)!;
        Assert.Equal(BackupStatus.Complete, futo.Status);
        Assert.Equal("abc123", futo.SnapshotId);
        Assert.Null(futo.Message);
        Assert.Equal(BackupStatus.Failed, s3.Status);
        Assert.NotNull(s3.Message);
        Assert.Equal(BackupStatus.Failed, run.Status);
        Assert.Equal(BackupStatus.Failed, run.Combined.Status);
        Assert.StartsWith("Your own S3 storage: ", run.Combined.Message, StringComparison.Ordinal);
        Assert.Single(fixture.Restic.Invocations, invocation => invocation.Arguments[0] == "forget");
    }

    [Fact]
    public async Task AFailedS3SecretOnlyFailsTheS3Destination()
    {
        var fixture = BothFixture();
        fixture.Secrets.Delete(SecretKey.S3SecretAccessKey);

        var run = await fixture.Engine.BackupAsync(Together, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, run.For(BackupDestination.Futo)?.Status);
        Assert.Equal(BackupStatus.Failed, run.For(BackupDestination.S3)?.Status);
        Assert.DoesNotContain(fixture.Restic.Invocations, IsS3);
    }

    [Fact]
    public async Task TheUploadLimitIsSplitBetweenTwoDestinations()
    {
        var fixture = BothFixture();
        var limit = new Throttle(1024 * 1024);

        await fixture.Engine.BackupAsync(Together with { Throttle = limit }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal([new Throttle(512 * 1024)], fixture.Proxy.StartThrottles);
        Assert.Equal("512", ArgumentAfter(Backups(fixture).Single(IsS3), "--limit-upload"));
    }

    [Fact]
    public async Task OnlyTheFutoBackupReadsRepositoryStatsAfterABackup()
    {
        var fixture = BothFixture();

        await fixture.Engine.BackupAsync(Together, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        var stats = fixture.Restic.Invocations.Where(invocation => invocation.Arguments[0] == "stats").ToList();
        Assert.Single(stats);
        Assert.DoesNotContain(stats, IsS3);
    }

    [Fact]
    public async Task OneDestinationGetsTheWholeUploadLimit()
    {
        var futoOnly = BothFixture();
        var s3Only = BothFixture();
        s3Only.Secrets.Delete(SecretKey.AccessToken);
        var limit = new Throttle(1024 * 1024);

        await futoOnly.Engine.BackupAsync(EngineFixture.Config with { Throttle = limit }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);
        await s3Only.Engine.BackupAsync(EngineFixture.Both with { Throttle = limit }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal([limit], futoOnly.Proxy.StartThrottles);
        Assert.Equal("1024", ArgumentAfter(Backups(s3Only).Single(), "--limit-upload"));
        Assert.Equal(0, s3Only.Proxy.Started);
    }

    [Fact]
    public async Task ALiveUploadLimitChangeIsSplitWhileBothRun()
    {
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var futoBackingUp = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fixture = BothFixture(async invocation =>
        {
            if (!IsS3(invocation))
            {
                futoBackingUp.SetResult();
            }

            await release.Task;
            return Success;
        });

        var backup = fixture.Engine.BackupAsync(Together, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);
        await futoBackingUp.Task;
        await fixture.Engine.UpdateThrottleAsync(new Throttle(2 * 1024 * 1024));
        release.SetResult();
        await backup;

        Assert.Equal([new Throttle(1024 * 1024)], fixture.Proxy.Throttles);
    }

    [Fact]
    public async Task OnlyTheFutoRepositoryIsReportedToFuto()
    {
        var fixture = BothFixture();

        await fixture.Engine.BackupAsync(Together, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.ReportScheduleAsync(Together, TimeZoneInfo.Utc, TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(1, fixture.Api.Calls.Count(call => call == "start"));
        Assert.Equal(1, fixture.Api.Calls.Count(call => call.StartsWith("end ", StringComparison.Ordinal)));
        Assert.All(fixture.Api.ReportedRepositories, id => Assert.Equal("repo-1", id));
        Assert.All(fixture.Api.Schedules, schedule => Assert.Equal("repo-1", schedule.RepositoryId));
        Assert.Single(fixture.Api.Logs, log => log.Summary == "Backup finished");
        Assert.DoesNotContain(EngineFixture.S3RepositoryId, JsonSerializer.Serialize(fixture.Api.Logs), StringComparison.Ordinal);
        Assert.DoesNotContain("s3.example.com", JsonSerializer.Serialize(fixture.Api.Logs), StringComparison.Ordinal);
    }

    [Fact]
    public void TheOverallStatusIsTheWorstOfTheDestinations()
    {
        Assert.Equal(BackupStatus.Failed, BackupStatuses.Worst([BackupStatus.Warn, BackupStatus.Failed]));
        Assert.Equal(BackupStatus.Warn, BackupStatuses.Worst([BackupStatus.Complete, BackupStatus.Warn]));
        Assert.Equal(BackupStatus.Warn, BackupStatuses.Worst([BackupStatus.Cancelled, BackupStatus.Warn]));
        Assert.Equal(BackupStatus.Cancelled, BackupStatuses.Worst([BackupStatus.Complete, BackupStatus.Cancelled]));
        Assert.Equal(BackupStatus.Incomplete, BackupStatuses.Worst([BackupStatus.Incomplete, BackupStatus.Complete]));
        Assert.Equal(BackupStatus.Complete, BackupStatuses.Worst([BackupStatus.Complete, BackupStatus.Complete]));
    }
}
