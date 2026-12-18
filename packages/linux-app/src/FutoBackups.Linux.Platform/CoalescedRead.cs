using System.Runtime.ExceptionServices;

namespace FutoBackups.Linux.Platform;

public sealed class CoalescedRead<T>(Func<Task<T?>> read, Action<long, T?, bool> publish)
    where T : class
{
    private const int Idle = 0;
    private const int Reading = 1;
    private const int Stale = 2;

    private int state;
    private int wakePending;
    private long readId;

    public Task? Request(bool wake = false)
    {
        if (wake)
        {
            Volatile.Write(ref wakePending, 1);
        }

        return Interlocked.Exchange(ref state, Stale) == Idle ? Task.Run(ReadUntilSettledAsync) : null;
    }

    private async Task ReadUntilSettledAsync()
    {
        ExceptionDispatchInfo? failure = null;
        do
        {
            Volatile.Write(ref state, Reading);
            var wake = Interlocked.Exchange(ref wakePending, 0) == 1;
            var id = Interlocked.Increment(ref readId);
            try
            {
                publish(id, await read().ConfigureAwait(false), wake);
            }
            catch (Exception error)
            {
                if (wake)
                {
                    Volatile.Write(ref wakePending, 1);
                }

                failure ??= ExceptionDispatchInfo.Capture(error);
            }
        }
        while (Interlocked.CompareExchange(ref state, Idle, Reading) != Reading);

        failure?.Throw();
    }
}
