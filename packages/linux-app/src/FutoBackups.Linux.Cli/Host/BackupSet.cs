using System.Runtime.ExceptionServices;

using FutoBackups.Core.State;

namespace FutoBackups.Linux.Cli.Host;

internal interface IBackupInstance
{
    string Name { get; }
    AppConfig Config { get; }
    bool IsBusy { get; }
    bool SessionExpired { get; }
    event Action? Changed;
    void Tick();
    void Cancel();
    Task ShutDownAsync(bool interrupted);
}

internal sealed partial class BackupSet<T>(Func<CancellationToken, Task<IReadOnlyList<T>>> open,
    QueuedEngine? engine, Action<Action> post, bool scheduled) : IAsyncDisposable where T : IBackupInstance
{
    public Action? Wake { get; init; }

    private readonly RunQueue manual = new();
    private readonly CancellationTokenSource stopping = new();
    private TaskCompletionSource? idle;
    private Task? observedQueue;
    private int cursor;
    private bool tickPosted;
    private bool rebuilding;
    private bool started;
    private bool closed;

    public IReadOnlyList<T> Instances { get; private set; } = [];
    public Task SessionSettled { get; private set; } = Task.CompletedTask;
    public bool IsBusy => rebuilding || !manual.Idle.IsCompleted || EngineBusy || Instances.Any(instance => instance.IsBusy);
    private bool EngineBusy => engine?.IsRunning == true;

    public async Task StartAsync(CancellationToken cancellation)
    {
        ObjectDisposedException.ThrowIf(closed, this);
        if (started) throw new InvalidOperationException();
        started = true;
        await LoadAsync(cancellation);
        if (Instances.Any(instance => instance.SessionExpired))
        {
            await ChangeSessionAsync(() => Task.CompletedTask, cancellation);
        }
    }

    private async Task LoadAsync(CancellationToken cancellation)
    {
        Instances = await open(cancellation);
        foreach (var instance in Instances) instance.Changed += Changed;
        cursor = 0;
    }

    public void Tick()
    {
        if (!scheduled || !started || closed || rebuilding || !SessionSettled.IsCompletedSuccessfully) return;
        if (IsBusy)
        {
            if (engine is not null && !engine.Idle.IsCompleted) ObserveIdle(engine.Idle);
            return;
        }

        for (var count = 0; count < Instances.Count; count++)
        {
            var instance = Instances[cursor];
            cursor = (cursor + 1) % Instances.Count;
            instance.Tick();
            if (IsBusy) break;
        }
    }

    private void ObserveIdle(Task pending)
    {
        if (ReferenceEquals(pending, observedQueue)) return;
        observedQueue = pending;
        _ = ResumeAsync(pending);
    }

    private async Task ResumeAsync(Task pending)
    {
        await pending;
        RequestTick();
    }

    private void RequestTick()
    {
        if (!scheduled || tickPosted || closed || rebuilding) return;
        tickPosted = true;
        post(() =>
        {
            tickPosted = false;
            if (Wake is null) Tick();
            else Wake();
        });
    }

    private void Changed()
    {
        if (closed || rebuilding) return;
        if (Instances.Any(instance => instance.SessionExpired))
        {
            SessionSettled = RebuildAsync(() => Task.CompletedTask);
        }
        else if (!Instances.Any(instance => instance.IsBusy))
        {
            idle?.TrySetResult();
            RequestTick();
        }
    }

    public async Task<TResult> ExecuteAsync<TResult>(Func<IReadOnlyList<T>, Task<TResult>> run, CancellationToken cancellation)
    {
        ObjectDisposedException.ThrowIf(closed, this);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellation, stopping.Token);
        try
        {
            return await manual.RunAsync(async () =>
            {
                await SessionSettled.WaitAsync(linked.Token);
                while (Instances.Any(instance => instance.IsBusy))
                {
                    idle = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                    await idle.Task.WaitAsync(linked.Token);
                    await SessionSettled.WaitAsync(linked.Token);
                }

                linked.Token.ThrowIfCancellationRequested();
                return await run(Instances);
            }, linked.Token);
        }
        finally
        {
            RequestTick();
        }
    }

    public Task ChangeSessionAsync(Func<Task> change, CancellationToken cancellation)
    {
        ObjectDisposedException.ThrowIf(closed, this);
        if (rebuilding) throw new InvalidOperationException();
        ExceptionDispatchInfo? failure = null;
        SessionSettled = RebuildAsync(async () =>
        {
            try
            {
                cancellation.ThrowIfCancellationRequested();
                await change();
            }
            catch (Exception error)
            {
                failure = ExceptionDispatchInfo.Capture(error);
            }
        });
        return CompleteAsync(SessionSettled);

        async Task CompleteAsync(Task settled)
        {
            await settled;
            failure?.Throw();
        }
    }

    private async Task RebuildAsync(Func<Task> change)
    {
        rebuilding = true;
        try
        {
            await Task.Yield();
            await CloseInstancesAsync(interrupted: false);
            await change();
            if (!closed) await LoadAsync(stopping.Token);
        }
        finally
        {
            rebuilding = false;
            idle?.TrySetResult();
            RequestTick();
        }
    }

    private async Task CloseInstancesAsync(bool interrupted)
    {
        var previous = Instances;
        Instances = [];
        foreach (var instance in previous) instance.Changed -= Changed;
        await Task.WhenAll(previous.Select(instance => instance.ShutDownAsync(interrupted)));
    }

    public async Task ShutDownAsync(bool interrupted)
    {
        if (closed) return;
        closed = true;
        stopping.Cancel();
        try
        {
            await SessionSettled;
        }
        finally
        {
            await CloseInstancesAsync(interrupted);
            await manual.Idle;
            stopping.Dispose();
        }
    }

    public ValueTask DisposeAsync() => new(ShutDownAsync(interrupted: false));
}
