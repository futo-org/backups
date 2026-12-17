using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class SilentService(DBusConnection connection, string name, string path) : IPathMethodHandler, IDisposable
{
    private readonly TaskCompletionSource asked = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Queue<MethodContext> unanswered = [];
    private bool disposed;
    private int calls;

    public string Path => path;

    public bool HandlesChildPaths => false;

    public Task Asked => asked.Task;

    public int Calls => Volatile.Read(ref calls);

    public static async Task<SilentService> ServeAsync(PrivateBus bus, string name, string path)
    {
        var connection = await bus.ConnectAsync().ConfigureAwait(false);
        var service = new SilentService(connection, name, path);
        try
        {
            connection.AddMethodHandler(service);
            await connection.RequestNameAsync(name, RequestNameOptions.Default).ConfigureAwait(false);
            return service;
        }
        catch
        {
            service.Dispose();
            throw;
        }
    }

    public Task PingAsync(DBusConnection caller, TimeSpan bound) => caller.CallMethodAsync(Ping(caller)).WaitAsync(bound, TestContext.Current.CancellationToken);

    public void AnswerWith(Action<MethodContext> reply)
    {
        lock (unanswered)
        {
            while (unanswered.TryDequeue(out var context))
            {
                using (context)
                {
                    reply(context);
                }
            }
        }
    }

    public ValueTask HandleMethodAsync(MethodContext context)
    {
        lock (unanswered)
        {
            if (disposed) return ValueTask.CompletedTask;
            context.DisposesAsynchronously = true;
            unanswered.Enqueue(context);
            Interlocked.Increment(ref calls);
            asked.TrySetResult();
            return ValueTask.CompletedTask;
        }
    }

    public void Dispose()
    {
        lock (unanswered)
        {
            if (disposed) return;
            disposed = true;
            if (unanswered.TryPeek(out var pending))
            {
                pending.HandleException(new OperationCanceledException("The silent service stopped"), shouldDisconnect: true);
            }

            while (unanswered.TryDequeue(out var context))
            {
                context.Dispose();
            }
        }

        connection.Dispose();
    }

    private MessageBuffer Ping(DBusConnection caller)
    {
        using var writer = caller.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: name, path: path, @interface: "org.freedesktop.DBus.Peer", member: "Ping", signature: null, flags: MessageFlags.None);
        return writer.CreateMessage();
    }
}
