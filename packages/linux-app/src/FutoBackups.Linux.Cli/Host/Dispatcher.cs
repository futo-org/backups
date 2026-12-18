using System.Threading.Channels;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class Dispatcher : SynchronizationContext
{
    private readonly Channel<Action> queue = Channel.CreateUnbounded<Action>(new UnboundedChannelOptions { SingleReader = true });

    public override void Post(SendOrPostCallback d, object? state) => queue.Writer.TryWrite(() => d(state));

    public override void Send(SendOrPostCallback d, object? state) => throw new NotSupportedException();

    private static async Task<T> RunOnDispatcherAsync<T>(Func<Task<T>> action) => await action();

    public static T Run<T>(Func<Task<T>> action)
    {
        var previous = Current;
        var dispatcher = new Dispatcher();
        SetSynchronizationContext(dispatcher);
        try
        {
            var result = RunOnDispatcherAsync(action);
            while (!result.IsCompleted)
            {
                dispatcher.queue.Reader.ReadAsync().AsTask().GetAwaiter().GetResult()();
            }

            return result.GetAwaiter().GetResult();
        }
        finally
        {
            dispatcher.queue.Writer.TryComplete();
            SetSynchronizationContext(previous);
        }
    }
}
