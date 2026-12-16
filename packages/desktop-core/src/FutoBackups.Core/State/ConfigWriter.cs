namespace FutoBackups.Core.State;

public sealed class ConfigWriter(Action<AppConfig> save, Action<Exception> failed)
{
    private readonly Lock gate = new();
    private AppConfig? pending;
    private Task pendingAfter = Task.CompletedTask;
    private Task writing = Task.CompletedTask;
    private bool draining;

    public void Write(AppConfig config, Task after)
    {
        lock (gate)
        {
            pending = config;
            if (!ReferenceEquals(pendingAfter, after))
            {
                pendingAfter = pendingAfter.IsCompleted ? after : Task.WhenAll(pendingAfter, after);
            }
            if (draining) return;
            draining = true;
            writing = Task.Run(DrainAsync);
        }
    }

    public Task FlushAsync()
    {
        lock (gate)
        {
            return writing;
        }
    }

    private async Task DrainAsync()
    {
        while (true)
        {
            AppConfig? config = null;
            Task after;
            lock (gate)
            {
                if (pending is null)
                {
                    draining = false;
                    return;
                }

                after = pendingAfter;
                if (after.IsCompleted)
                {
                    config = pending;
                    pending = null;
                    pendingAfter = Task.CompletedTask;
                }
            }

            await after.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            if (config is null) continue;
            try
            {
                save(config);
            }
            catch (Exception error)
            {
                failed(error);
            }
        }
    }
}
