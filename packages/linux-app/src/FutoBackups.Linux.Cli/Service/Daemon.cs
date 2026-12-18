using System.Threading.Channels;

using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Service;

internal interface IServiceHost
{
    Task StartAsync(Action wake, CancellationToken cancellation);
    void Tick(bool allowScheduled, bool refreshMachine);
    bool IsIdle { get; }
    Task<int> HandleAsync(CommandLine command, CommandTerminal terminal);
    Task ShutDownAsync(bool interrupted);
}

internal sealed class Daemon(ControlServer server, IServiceHost host, Func<IDisposable?> tryAcquire,
    TimeProvider clock, Func<string?> executable, Action<string> notify, Action waiting)
{
    private readonly Channel<bool> ticks = Channel.CreateBounded<bool>(1);
    private readonly Lock gate = new();
    private readonly TaskCompletionSource handlersFinished = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Task draining = Task.CompletedTask;
    private int active;
    private bool upgrading;
    private bool stopping;

    public async Task<int> RunAsync(CancellationToken stop)
    {
        try
        {
            var held = await AcquireAsync(stop);
            try
            {
                return await ServeAsync(stop);
            }
            finally
            {
                if (draining.IsCompleted) held.Dispose();
                else _ = ReleaseAfterDrainAsync(held);
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested)
        {
            return ExitCode.Done;
        }
    }

    private async Task ReleaseAfterDrainAsync(IDisposable held)
    {
        using (held) await draining.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
    }

    private async Task<IDisposable> AcquireAsync(CancellationToken stop)
    {
        var announced = false;
        while (true)
        {
            stop.ThrowIfCancellationRequested();
            if (tryAcquire() is { } held) return held;
            if (!announced) waiting();
            announced = true;
            await Task.Delay(CliConstants.LockPoll, clock, stop);
        }
    }

    private void Wake() => ticks.Writer.TryWrite(false);

    private async Task<int> ServeAsync(CancellationToken stop)
    {
        using var accepting = CancellationTokenSource.CreateLinkedTokenSource(stop);
        using var abort = CancellationTokenSource.CreateLinkedTokenSource(stop);
        var scheduler = SynchronizationContext.Current is null ? TaskScheduler.Default : TaskScheduler.FromCurrentSynchronizationContext();
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var serving = Task.CompletedTask;
        var restart = false;
        try
        {
            await host.StartAsync(Wake, stop);
            stop.ThrowIfCancellationRequested();
            serving = Task.Run(() => server.RunAsync(DispatchAsync, () => ready.SetResult(), accepting.Token, abort.Token), CancellationToken.None);
            await Task.WhenAny(ready.Task, serving).Unwrap();
            stop.ThrowIfCancellationRequested();
            using var timer = clock.CreateTimer(_ => ticks.Writer.TryWrite(true), null, TimeSpan.Zero, CliConstants.TickInterval);
            notify(Systemd.Ready);
            while (true)
            {
                var next = ticks.Reader.ReadAsync(stop).AsTask();
                if (await Task.WhenAny(next, serving) == serving)
                {
                    await serving;
                    stop.ThrowIfCancellationRequested();
                    throw new IOException();
                }

                var refreshMachine = await next;
                stop.ThrowIfCancellationRequested();
                lock (gate)
                {
                    upgrading |= executable()?.EndsWith(" (deleted)", StringComparison.Ordinal) == true;
                    if (upgrading && active == 0 && host.IsIdle)
                    {
                        stopping = true;
                        restart = true;
                        return ExitCode.Restart;
                    }

                    host.Tick(!upgrading, refreshMachine);
                }
            }
        }
        finally
        {
            lock (gate)
            {
                stopping = true;
                if (active == 0) handlersFinished.TrySetResult();
            }
            accepting.Cancel();
            if (!restart) abort.Cancel();
            try
            {
                if (ready.Task.IsCompletedSuccessfully) notify(Systemd.Stopping);
            }
            finally
            {
                draining = Task.WhenAll(ShutDownAsync(), serving, handlersFinished.Task);
                await draining.WaitAsync(CliConstants.ShutdownBudget, clock, CancellationToken.None);
            }
        }

        async Task ShutDownAsync() => await host.ShutDownAsync(interrupted: !restart);

        Task<int> DispatchAsync(CommandLine command, CommandTerminal terminal) =>
            Task.Factory.StartNew(() => HandleAsync(command, terminal), CancellationToken.None, TaskCreationOptions.DenyChildAttach, scheduler).Unwrap();
    }

    private async Task<int> HandleAsync(CommandLine command, CommandTerminal terminal)
    {
        lock (gate)
        {
            if (stopping || terminal.Disconnected.IsCancellationRequested) return ExitCode.Busy;
            active++;
        }

        try
        {
            return await host.HandleAsync(command, terminal);
        }
        finally
        {
            lock (gate)
            {
                active--;
                if (stopping && active == 0) handlersFinished.TrySetResult();
                if (upgrading) Wake();
            }
        }
    }
}
