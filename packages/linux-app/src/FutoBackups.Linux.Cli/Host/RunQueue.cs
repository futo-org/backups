namespace FutoBackups.Linux.Cli.Host;

internal sealed class RunQueue
{
    private readonly Lock gate = new();
    private Task tail = Task.CompletedTask;

    public Task Idle
    {
        get
        {
            lock (gate) return tail;
        }
    }

    public async Task<T> RunAsync<T>(Func<Task<T>> run, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        var turn = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Task previous;
        lock (gate)
        {
            previous = tail;
            tail = turn.Task;
        }

        try
        {
            await previous.WaitAsync(cancellation);
            cancellation.ThrowIfCancellationRequested();
            return await run();
        }
        finally
        {
            if (previous.IsCompleted) turn.SetResult();
            else _ = ReleaseAfterAsync(previous, turn);
        }
    }

    private static async Task ReleaseAfterAsync(Task previous, TaskCompletionSource turn)
    {
        await previous.ConfigureAwait(false);
        turn.SetResult();
    }
}
