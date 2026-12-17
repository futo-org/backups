using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class UsbWatchTests
{
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(2);

    [Fact]
    public void NothingIsScannedUntilSomethingWatches()
    {
        var clock = new ManualClock();
        var scans = 0;

        using var watch = new UsbWatch(clock, Interval, () => scans++);

        Assert.False(watch.IsWatching);
        Assert.Equal((Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan), clock.Timer.Schedule);
        Assert.Equal(0, scans);
    }

    [Fact]
    public void WatchingScansAtOnceAndThenOnEveryInterval()
    {
        var clock = new ManualClock();
        var scans = 0;
        using var watch = new UsbWatch(clock, Interval, () => scans++);

        using var held = watch.Hold();
        clock.Timer.Fire();
        clock.Timer.Fire();

        Assert.True(watch.IsWatching);
        Assert.Equal((TimeSpan.Zero, Interval), clock.Timer.Schedule);
        Assert.Equal(2, scans);
    }

    [Fact]
    public void ScanningStopsOnlyWhenTheLastWatcherLetsGo()
    {
        var clock = new ManualClock();
        var scans = 0;
        using var watch = new UsbWatch(clock, Interval, () => scans++);
        var first = watch.Hold();
        var second = watch.Hold();

        first.Dispose();
        first.Dispose();
        Assert.True(watch.IsWatching);
        Assert.Equal(1, clock.Timer.Changes);

        second.Dispose();
        clock.Timer.Fire();
        Assert.Equal(0, scans);
        Assert.False(watch.IsWatching);
        Assert.Equal((Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan), clock.Timer.Schedule);

        using var again = watch.Hold();
        Assert.Equal((TimeSpan.Zero, Interval), clock.Timer.Schedule);
    }

    [Fact]
    public void AStoppedWatchNeverScansAgain()
    {
        var clock = new ManualClock();
        var scans = 0;
        var watch = new UsbWatch(clock, Interval, () => scans++);
        var held = watch.Hold();

        watch.Dispose();
        clock.Timer.Fire();
        Assert.Equal(0, scans);

        held.Dispose();
        using var late = watch.Hold();
        clock.Timer.Fire();
        Assert.Equal(0, scans);

        Assert.True(clock.Timer.Disposed);
        Assert.False(watch.IsWatching);
        Assert.Equal(1, clock.Timer.Changes);
    }

    private sealed class ManualClock : TimeProvider
    {
        public ManualTimer Timer { get; private set; } = null!;

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Timer = new ManualTimer(() => callback(state), (dueTime, period));
            return Timer;
        }
    }

    private sealed class ManualTimer(Action tick, (TimeSpan Due, TimeSpan Period) schedule) : ITimer
    {
        public (TimeSpan Due, TimeSpan Period) Schedule { get; private set; } = schedule;

        public int Changes { get; private set; }

        public bool Disposed { get; private set; }

        public void Fire() => tick();

        public bool Change(TimeSpan dueTime, TimeSpan period)
        {
            Changes++;
            Schedule = (dueTime, period);
            return true;
        }

        public void Dispose() => Disposed = true;

        public ValueTask DisposeAsync()
        {
            Dispose();
            return ValueTask.CompletedTask;
        }
    }
}
