using System.Globalization;
using System.Text.Json;

using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

using static FutoBackups.Core.Tests.Engine.BothDestinationsEngineTests;

namespace FutoBackups.Core.Tests.Engine;

public class BackupOrderEngineTests
{
    private static AppConfig InOrder(DestinationOrder order) => EngineFixture.Both with { DestinationOrder = order };

    private static BackupDestination DestinationOf(ResticInvocation invocation) => IsS3(invocation) ? BackupDestination.S3 : BackupDestination.Futo;

    [Theory]
    [InlineData(null, BackupDestination.Futo, BackupDestination.S3)]
    [InlineData(DestinationOrder.FutoFirst, BackupDestination.Futo, BackupDestination.S3)]
    [InlineData(DestinationOrder.S3First, BackupDestination.S3, BackupDestination.Futo)]
    public async Task OneAfterAnotherBacksUpInTheChosenOrderWithoutOverlap(DestinationOrder? order, BackupDestination first, BackupDestination second)
    {
        var gate = new Lock();
        var running = 0;
        var mostAtOnce = 0;
        var events = new List<string>();
        var fixture = BothFixture(async invocation =>
        {
            lock (gate)
            {
                mostAtOnce = Math.Max(mostAtOnce, ++running);
                events.Add($"start {DestinationOf(invocation)}");
            }

            await Task.Delay(50, TestContext.Current.CancellationToken);
            lock (gate)
            {
                running--;
                events.Add($"end {DestinationOf(invocation)}");
            }

            return Success;
        });
        var activities = new List<(BackupDestination, EngineActivity)>();

        var run = await fixture.Engine.BackupAsync(EngineFixture.Both with { DestinationOrder = order }, (destination, activity) =>
        {
            lock (activities)
            {
                activities.Add((destination, activity));
            }
        }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(1, mostAtOnce);
        Assert.Equal([$"start {first}", $"end {first}", $"start {second}", $"end {second}"], events);
        Assert.Equal([first, second], run.Destinations.Select(result => result.Destination));
        Assert.All(run.Destinations, result => Assert.Equal(BackupStatus.Complete, result.Record.Status));
        Assert.Equal((second, new EngineActivity.Waiting()), activities[0]);
        Assert.Equal((first, new EngineActivity.Preparing()), activities[1]);
        Assert.True(activities.FindLastIndex(entry => entry.Item1 == first) < activities.FindIndex(entry => entry == (second, new EngineActivity.Preparing())));
        Assert.False(fixture.Engine.IsRunning);
    }

    [Theory]
    [InlineData(DestinationOrder.FutoFirst)]
    [InlineData(DestinationOrder.S3First)]
    public async Task AFailingFirstDestinationDoesNotSkipTheSecond(DestinationOrder order)
    {
        var failing = order == DestinationOrder.FutoFirst ? BackupDestination.Futo : BackupDestination.S3;
        var fixture = BothFixture(invocation => Task.FromResult(DestinationOf(invocation) == failing ? new ResticResult(1, string.Empty, "Fatal: unable to open repository") : Success));

        var run = await fixture.Engine.BackupAsync(InOrder(order), (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(failing, run.Destinations[0].Destination);
        Assert.Equal(BackupStatus.Failed, run.Destinations[0].Record.Status);
        Assert.Equal(BackupStatus.Complete, run.Destinations[1].Record.Status);
        Assert.Equal("abc123", run.Destinations[1].Record.SnapshotId);
        Assert.Equal(2, Backups(fixture).Count());
    }

    [Fact]
    public async Task AFirstDestinationThatCannotStartDoesNotSkipTheSecond()
    {
        var fixture = BothFixture();
        fixture.Secrets.Delete(SecretKey.S3SecretAccessKey);

        var run = await fixture.Engine.BackupAsync(InOrder(DestinationOrder.S3First), (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, run.For(BackupDestination.S3)?.Status);
        Assert.Equal(BackupStatus.Complete, run.For(BackupDestination.Futo)?.Status);
        Assert.False(IsS3(Backups(fixture).Single()));
    }

    [Theory]
    [InlineData(DestinationOrder.FutoFirst)]
    [InlineData(DestinationOrder.S3First)]
    public async Task CancellingStopsTheCurrentDestinationAndSkipsTheRest(DestinationOrder order)
    {
        var fixture = BothFixture();
        var backingUp = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Restic.Handler = async (invocation, _, cancellation) =>
        {
            if (invocation.Arguments[0] != "backup") return Success;
            backingUp.TrySetResult();
            await Task.Delay(Timeout.Infinite, cancellation);
            return Success;
        };
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);

        var backup = fixture.Engine.BackupAsync(InOrder(order), (_, _) => { }, cancellation: cancel.Token);
        await backingUp.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await cancel.CancelAsync();
        var run = await backup;

        var first = order == DestinationOrder.FutoFirst ? BackupDestination.Futo : BackupDestination.S3;
        Assert.Equal(first, DestinationOf(Backups(fixture).Single()));
        Assert.Equal(first, run.Destinations[0].Destination);
        Assert.All(run.Destinations, result => Assert.Equal(BackupStatus.Cancelled, result.Record.Status));
        Assert.Equal(BackupStatus.Cancelled, run.Status);
        Assert.All(fixture.Restic.Invocations.Where(invocation => invocation.Environment.ContainsKey("RESTIC_REPOSITORY")), invocation => Assert.Equal(first, DestinationOf(invocation)));
        Assert.False(fixture.Engine.IsRunning);
    }

    [Theory]
    [InlineData(DestinationOrder.FutoFirst)]
    [InlineData(DestinationOrder.S3First)]
    public async Task EachDestinationGetsTheWholeUploadLimitOneAfterAnother(DestinationOrder order)
    {
        var fixture = BothFixture();
        var limit = new Throttle(1024 * 1024);

        await fixture.Engine.BackupAsync(InOrder(order) with { Throttle = limit }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal([limit], fixture.Proxy.StartThrottles);
        Assert.Equal("1024", ArgumentAfter(Backups(fixture).Single(IsS3), "--limit-upload"));
    }

    [Fact]
    public async Task ALiveUploadLimitChangeIsNotSplitOneAfterAnother()
    {
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var futoBackingUp = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fixture = BothFixture(async invocation =>
        {
            if (!IsS3(invocation))
            {
                futoBackingUp.SetResult();
                await release.Task;
            }

            return Success;
        });

        var backup = fixture.Engine.BackupAsync(InOrder(DestinationOrder.FutoFirst), (_, _) => { }, cancellation: TestContext.Current.CancellationToken);
        await futoBackingUp.Task;
        await fixture.Engine.UpdateThrottleAsync(new Throttle(2 * 1024 * 1024));
        release.SetResult();
        await backup;

        Assert.Equal([new Throttle(2 * 1024 * 1024)], fixture.Proxy.Throttles);
        Assert.Equal("2048", ArgumentAfter(Backups(fixture).Single(IsS3), "--limit-upload"));
    }

    [Fact]
    public async Task AQueuedS3BackupTakesTheUploadLimitInForceWhenItStarts()
    {
        var evening = false;
        var fixture = BothFixture(
            invocation =>
            {
                if (!IsS3(invocation)) Volatile.Write(ref evening, true);
                return Task.FromResult(Success);
            },
            environment => environment with { Now = () => DateTimeOffset.Parse(Volatile.Read(ref evening) ? "2026-11-25T20:00:00Z" : "2026-11-25T12:00:00Z", CultureInfo.InvariantCulture) });

        await fixture.Engine.BackupAsync(InOrder(DestinationOrder.FutoFirst) with { Throttle = new Throttle(2 * 1024 * 1024, "19:00-21:00") }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Null(ArgumentAfter(Backups(fixture).Single(IsS3), "--limit-upload"));
    }

    [Theory]
    [InlineData(DestinationOrder.FutoFirst)]
    [InlineData(DestinationOrder.S3First)]
    public async Task OnlyTheFutoRepositoryIsReportedToFutoOneAfterAnother(DestinationOrder order)
    {
        var fixture = BothFixture();

        await fixture.Engine.BackupAsync(InOrder(order), (_, _) => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.ReportScheduleAsync(InOrder(order), TimeZoneInfo.Utc, TestContext.Current.CancellationToken);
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
    public async Task OneDestinationNeverWaits()
    {
        var fixture = BothFixture();
        var activities = new List<(BackupDestination, EngineActivity)>();

        await fixture.Engine.BackupAsync(EngineFixture.Config, (destination, activity) => activities.Add((destination, activity)), cancellation: TestContext.Current.CancellationToken);

        Assert.DoesNotContain(activities, entry => entry.Item2 is EngineActivity.Waiting);
    }
}
