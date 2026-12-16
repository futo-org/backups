namespace FutoBackups.Linux.Platform;

public sealed class UsbWatch : IDisposable
{
    private readonly Lock gate = new();
    private readonly TimeSpan interval;
    private readonly ITimer timer;
    private int holders;
    private bool disposed;

    public UsbWatch(TimeProvider clock, TimeSpan interval, Action scan)
    {
        this.interval = interval;
        timer = clock.CreateTimer(_ =>
        {
            if (IsWatching) scan();
        }, null, Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
    }

    public bool IsWatching
    {
        get
        {
            lock (gate)
            {
                return holders > 0 && !disposed;
            }
        }
    }

    public IDisposable Hold()
    {
        lock (gate)
        {
            if (++holders == 1 && !disposed)
            {
                timer.Change(TimeSpan.Zero, interval);
            }
        }

        return new Holder(this);
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (disposed) return;
            disposed = true;
            timer.Dispose();
        }
    }

    private void Release()
    {
        lock (gate)
        {
            if (--holders == 0 && !disposed)
            {
                timer.Change(Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
            }
        }
    }

    private sealed class Holder(UsbWatch watch) : IDisposable
    {
        private int released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref released, 1) == 0)
            {
                watch.Release();
            }
        }
    }
}
