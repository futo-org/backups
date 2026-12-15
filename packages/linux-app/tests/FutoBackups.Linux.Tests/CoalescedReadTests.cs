using System.Collections.Concurrent;

using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class CoalescedReadTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);

    [Fact]
    public async Task ARequestDuringAReadReadsAgainBeforeTheGateReopens()
    {
        var reads = new BlockingCollection<TaskCompletionSource<string?>>();
        var published = new ConcurrentQueue<(long Id, string? Value, bool Wake)>();
        var refresher = new CoalescedRead<string>(() => NextRead(reads), (id, value, wake) => published.Enqueue((id, value, wake)));

        var running = refresher.Request();
        var first = Take(reads);
        Assert.Null(refresher.Request());
        first.SetResult("on AC");
        var second = Take(reads);
        Assert.Null(refresher.Request());
        second.SetResult("on battery");
        Take(reads).SetResult("on battery");
        await running!.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal([(1L, "on AC", false), (2L, "on battery", false), (3L, "on battery", false)], published);
    }

    [Fact]
    public async Task ARequestDuringAFailedReadIsStillReadAndTheFailureStillSurfaces()
    {
        var reads = new BlockingCollection<TaskCompletionSource<string?>>();
        var published = new ConcurrentQueue<(long Id, string? Value, bool Wake)>();
        var refresher = new CoalescedRead<string>(() => NextRead(reads), (id, value, wake) => published.Enqueue((id, value, wake)));

        var running = refresher.Request();
        var first = Take(reads);
        Assert.Null(refresher.Request(wake: true));
        first.SetException(new InvalidOperationException("unexpected"));
        Take(reads).SetResult("after wake");

        await Assert.ThrowsAsync<InvalidOperationException>(() => running!.WaitAsync(Limit, TestContext.Current.CancellationToken));
        Assert.Equal([(2L, "after wake", true)], published);
    }

    [Fact]
    public async Task AWakeIsPublishedWithTheFirstReadThatStartedAfterIt()
    {
        var gate = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var reading = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var readsSeen = 0;
        var published = new ConcurrentQueue<(long Id, string? Value, bool Wake)>();
        var refresher = new CoalescedRead<string>(
            () =>
            {
                if (Interlocked.Increment(ref readsSeen) > 1) return Task.FromResult<string?>("after wake");
                reading.SetResult();
                return gate.Task;
            },
            (id, value, wake) => published.Enqueue((id, value, wake)));

        var running = refresher.Request();
        await reading.Task.WaitAsync(Limit, TestContext.Current.CancellationToken);
        Assert.Null(refresher.Request(wake: true));
        gate.SetResult("before wake");
        await running!.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal([(1L, "before wake", false), (2L, "after wake", true)], published);
    }

    [Fact]
    public async Task AWakeTakenByAFailedReadIsCarriedByTheNextRequest()
    {
        var calls = 0;
        var published = new ConcurrentQueue<(string? Value, bool Wake)>();
        var refresher = new CoalescedRead<string>(
            () => Interlocked.Increment(ref calls) == 1 ? throw new InvalidOperationException("unexpected") : Task.FromResult<string?>("fine"),
            (_, value, wake) => published.Enqueue((value, wake)));

        await Assert.ThrowsAsync<InvalidOperationException>(() => refresher.Request(wake: true)!);
        await refresher.Request()!.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal([("fine", true)], published);
    }

    [Fact]
    public async Task AFailedReadReopensTheGate()
    {
        var calls = 0;
        var published = new ConcurrentQueue<string?>();
        var refresher = new CoalescedRead<string>(
            () => Interlocked.Increment(ref calls) == 1 ? throw new InvalidOperationException("unexpected") : Task.FromResult<string?>("fine"),
            (_, value, _) => published.Enqueue(value));

        await Assert.ThrowsAsync<InvalidOperationException>(() => refresher.Request()!);
        var again = refresher.Request();

        Assert.NotNull(again);
        await again.WaitAsync(Limit, TestContext.Current.CancellationToken);
        Assert.Equal(["fine"], published);
    }

    private static Task<string?> NextRead(BlockingCollection<TaskCompletionSource<string?>> reads)
    {
        var read = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        reads.Add(read);
        return read.Task;
    }

    private static TaskCompletionSource<string?> Take(BlockingCollection<TaskCompletionSource<string?>> reads)
    {
        Assert.True(reads.TryTake(out var read, (int)Limit.TotalMilliseconds, TestContext.Current.CancellationToken), "the read was never started");
        return read;
    }
}
