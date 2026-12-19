namespace FutoBackups.Linux.Cli.Tests;

internal sealed class ManualClock : TimeProvider
{
    private readonly Lock gate = new();
    private readonly List<Timer> timers = [];
    private long timestamp;

    public override long TimestampFrequency => TimeSpan.TicksPerSecond;
    public override long GetTimestamp() => Interlocked.Read(ref timestamp);

    public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
    {
        var timer = new Timer(this, callback, state);
        timer.Change(dueTime, period);
        return timer;
    }

    public void Advance(double seconds)
    {
        Timer[] due;
        lock (gate)
        {
            timestamp += TimeSpan.FromSeconds(seconds).Ticks;
            due = [.. timers.Where(timer => timer.Due <= timestamp)];
            foreach (var timer in due) timer.Change(timer.Period, timer.Period);
        }

        foreach (var timer in due) timer.Fire();
    }

    public bool HasTimer(double seconds)
    {
        lock (gate) return timers.Any(timer => timer.Due == timestamp + TimeSpan.FromSeconds(seconds).Ticks);
    }

    private sealed class Timer(ManualClock clock, TimerCallback callback, object? state) : ITimer
    {
        public long Due { get; private set; }
        public TimeSpan Period { get; private set; }
        public void Fire() => callback(state);

        public bool Change(TimeSpan dueTime, TimeSpan period)
        {
            lock (clock.gate)
            {
                clock.timers.Remove(this);
                if (dueTime != Timeout.InfiniteTimeSpan)
                {
                    Due = clock.timestamp + dueTime.Ticks;
                    Period = period;
                    clock.timers.Add(this);
                }
                return true;
            }
        }

        public void Dispose() => Change(Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);

        public ValueTask DisposeAsync()
        {
            Dispose();
            return ValueTask.CompletedTask;
        }
    }
}
