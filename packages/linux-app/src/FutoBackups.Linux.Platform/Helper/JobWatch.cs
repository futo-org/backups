using FutoBackups.Linux.Platform.DBus;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.Helper;

internal sealed class JobWatch(DBusConnection system, TimeSpan bound) : IDisposable
{
    private const ObserverFlags UntilDisconnected = ObserverFlags.EmitOnConnectionClosed | ObserverFlags.EmitOnConnectionFailed;
    private const string NoOwnerError = "org.freedesktop.DBus.Error.NameHasNoOwner";

    private readonly Lock gate = new();
    private readonly List<JobSignal> early = [];
    private readonly List<IDisposable> subscriptions = [];
    private readonly HashSet<string> owners = [];
    private readonly TaskCompletionSource<HelperBackupResult> finished = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private StartedJob? expected;
    private HelperCleanup? cleanup;
    private bool disposed;

    public Task<HelperBackupResult> Finished => finished.Task;

    public async Task WatchFinishedAsync()
    {
        Keep(await SubscribeAsync(system.AddMatchAsync(OwnerChanges(SnapshotHelper.BusName), ReadNewOwner, OnHelperOwnerChanged, false, ObserverFlags.None)).ConfigureAwait(false));
        await ResolveOwnerAsync().ConfigureAwait(false);
        var rule = new MatchRule
        {
            Type = MessageType.Signal,
            Interface = SnapshotHelper.JobInterface,
            PathNamespace = SnapshotHelper.JobPathPrefix,
        };
        Keep(await SubscribeAsync(system.AddMatchAsync(rule, ReadJobSignal, OnJobSignal, false, UntilDisconnected)).ConfigureAwait(false));
    }

    public void Expect(StartedJob job)
    {
        lock (gate)
        {
            expected = job;
            foreach (var signal in early)
            {
                Accept(signal);
            }

            early.Clear();
        }
    }

    public async Task WatchHelperAsync(string helper)
    {
        Keep(await SubscribeAsync(system.AddMatchAsync(OwnerChanges(helper), ReadNewOwner, OnJobHelperChanged, false, ObserverFlags.None)).ConfigureAwait(false));
        if (!await Bus.NameHasOwnerAsync(system, helper).WaitAsync(bound).ConfigureAwait(false)) Lose(null);
    }

    public void Dispose()
    {
        IDisposable[] detached;
        lock (gate)
        {
            disposed = true;
            detached = [.. subscriptions];
            subscriptions.Clear();
        }

        foreach (var subscription in detached)
        {
            subscription.Dispose();
        }
    }

    private async Task ResolveOwnerAsync()
    {
        try
        {
            await Bus.CallDaemonAsync(system, "GetNameOwner", SnapshotHelper.BusName, (message, _) =>
            {
                var current = message.GetBodyReader().ReadString();
                lock (gate)
                {
                    owners.Add(current);
                }

                return current;
            }).WaitAsync(bound).ConfigureAwait(false);
        }
        catch (DBusErrorReplyException error) when (error.ErrorName == NoOwnerError)
        {
        }
    }

    private async Task<IDisposable> SubscribeAsync(ValueTask<IDisposable> subscribing)
    {
        var subscription = subscribing.AsTask();
        try
        {
            return await subscription.WaitAsync(bound).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            _ = subscription.ContinueWith(static late => late.Result.Dispose(), CancellationToken.None, TaskContinuationOptions.OnlyOnRanToCompletion, TaskScheduler.Default);
            throw;
        }
    }

    private void Keep(IDisposable subscription)
    {
        lock (gate)
        {
            if (!disposed)
            {
                subscriptions.Add(subscription);
                return;
            }
        }

        subscription.Dispose();
    }

    private JobSignal? ReadJobSignal(Message message, object? state) =>
        FromHelper(message.SenderAsString) ? HelperWire.ReadJobSignal(message, state) : null;

    private bool FromHelper(string? sender)
    {
        lock (gate)
        {
            return sender is not null && (expected is null ? owners.Contains(sender) : sender == expected.Helper);
        }
    }

    private void OnJobSignal(Notification<JobSignal?> notification)
    {
        if (notification.IsCompletion)
        {
            Lose(notification.CompletionReason);
            return;
        }

        if (notification.Value is not { } signal) return;
        lock (gate)
        {
            if (expected is null)
            {
                if (owners.Contains(signal.Sender)) early.Add(signal);
            }
            else
            {
                Accept(signal);
            }
        }
    }

    private void Accept(JobSignal signal)
    {
        if (signal.Sender != expected?.Helper || signal.Job != expected.Job) return;
        switch (signal)
        {
            case CleanupSignal report:
                cleanup = report.Report;
                break;
            case FinishedSignal completed:
                finished.TrySetResult(completed.Result with { Cleanup = cleanup });
                break;
        }
    }

    private void OnHelperOwnerChanged(Notification<string?> notification)
    {
        if (!notification.HasValue || notification.Value is not { Length: > 0 } current) return;
        lock (gate)
        {
            owners.Add(current);
        }
    }

    private void OnJobHelperChanged(Notification<string?> notification)
    {
        if (notification.HasValue && notification.Value is { Length: 0 }) Lose(null);
    }

    private void Lose(Exception? reason) =>
        finished.TrySetException(new SnapshotHelperLostException("The snapshot helper left the bus before the backup finished", reason));

    private static MatchRule OwnerChanges(string name) => new()
    {
        Type = MessageType.Signal,
        Sender = Bus.DaemonName,
        Path = Bus.DaemonPath,
        Interface = Bus.DaemonName,
        Member = "NameOwnerChanged",
        Arg0 = name,
    };

    private static string? ReadNewOwner(Message message, object? state)
    {
        if (message.SignatureAsString != "sss") return null;
        var reader = message.GetBodyReader();
        reader.ReadString();
        reader.ReadString();
        return reader.ReadString();
    }
}
