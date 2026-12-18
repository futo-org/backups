namespace FutoBackups.Core.Models;

public sealed record StopGraces(TimeSpan Cancel, TimeSpan Quit, TimeSpan SystemShutDown, TimeSpan SignOut, TimeSpan Settle)
{
    public static readonly StopGraces Default = new(
        Cancel: TimeSpan.FromSeconds(60),
        Quit: TimeSpan.FromSeconds(30),
        SystemShutDown: TimeSpan.FromSeconds(20),
        SignOut: TimeSpan.FromSeconds(30),
        Settle: TimeSpan.FromSeconds(15));
}

internal sealed class OperationStop : IDisposable
{
    private readonly CancellationTokenSource requested = new();
    private readonly CancellationTokenSource kill = new();
    private readonly Lock gate = new();
    private long? killAt;
    private bool disposed;

    public CancellationToken Requested => requested.Token;

    public CancellationToken Kill => kill.Token;

    public void Stop(TimeSpan grace)
    {
        var killsNow = false;
        lock (gate)
        {
            if (disposed) return;
            var at = Environment.TickCount64 + (long)Math.Max(0, grace.TotalMilliseconds);
            if (killAt is null || at < killAt)
            {
                killAt = at;
                if (grace > TimeSpan.Zero)
                {
                    kill.CancelAfter(grace);
                }
                else
                {
                    killsNow = true;
                }
            }
        }

        try
        {
            requested.Cancel();
            if (killsNow)
            {
                kill.Cancel();
            }
        }
        catch (ObjectDisposedException)
        {
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            disposed = true;
        }

        requested.Dispose();
        kill.Dispose();
    }
}
