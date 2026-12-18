using System.Text;
using System.Threading.Channels;

using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Ipc;

internal sealed class ControlSession(ControlProtocol wire, TimeProvider clock, CancellationTokenSource disconnected)
{
    private const int Chunk = 8192;
    private readonly Channel<Batch> output = Channel.CreateBounded<Batch>(128);
    private readonly Lock gate = new();
    private readonly CancellationToken closed = disconnected.Token;
    private Batch? tail;
    private TaskCompletionSource<string?>? pending;

    public async Task RunAsync(HostRequest request, HandleCommand handle)
    {
        var command = CommandLine.Parse(request.Arguments);
        if (request.Protocol != ControlProtocol.Version || command.Error is not null || command.Has(Verbs.Help)
            || command.Verb is Verbs.Daemon or Verbs.Version)
        {
            await SendAsync(new HostEvent(ControlProtocol.Incompatible));
            return;
        }

        using var stdout = new EventWriter(ControlProtocol.Output, this);
        using var stderr = new EventWriter(ControlProtocol.Error, this);
        var terminal = new CommandTerminal(stdout, stderr, request.Interactive && !command.NonInteractive,
            request.StandardInput, ReadAsync, closed);
        var reader = ReceiveAsync();
        var writer = SendEventsAsync();
        Task<int>? handling = null;
        try
        {
            closed.ThrowIfCancellationRequested();
            handling = handle(command, terminal);
            var exit = await handling.WaitAsync(closed);
            if (terminal.Setup is { } result) await EmitAsync(new HostEvent(ControlProtocol.Setup, Setup: result));
            await EmitAsync(new HostEvent(ControlProtocol.Result, Exit: exit));
        }
        catch (OperationCanceledException) when (closed.IsCancellationRequested)
        {
            if (handling is not null) _ = ObserveAsync(handling);
        }
        catch (Exception)
        {
            Emit(new HostEvent(ControlProtocol.Failed));
        }
        finally
        {
            output.Writer.TryComplete();
            await writer;
            await disconnected.CancelAsync();
            await reader;
        }
    }

    private static async Task ObserveAsync(Task task) => await task.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);

    private bool TryEmit(HostEvent message)
    {
        lock (gate)
        {
            if (closed.IsCancellationRequested || tail?.TryAppend(message) == true) return true;
            var next = new Batch(message);
            if (!output.Writer.TryWrite(next)) return false;
            tail = next;
            return true;
        }
    }

    private void Emit(HostEvent message)
    {
        if (!TryEmit(message)) _ = disconnected.CancelAsync();
    }

    private async ValueTask EmitAsync(HostEvent message)
    {
        closed.ThrowIfCancellationRequested();
        while (!TryEmit(message))
        {
            if (!await output.Writer.WaitToWriteAsync(closed)) return;
        }
    }

    private Task<string?> ReadAsync(InputKind kind)
    {
        var response = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        if (Interlocked.CompareExchange(ref pending, response, null) is not null) throw new InvalidOperationException();
        Emit(new HostEvent(kind switch
        {
            InputKind.Hidden => ControlProtocol.Hidden,
            InputKind.StandardInput => ControlProtocol.StandardInput,
            _ => ControlProtocol.Line,
        }));
        return response.Task;
    }

    private async Task ReceiveAsync()
    {
        try
        {
            while (true)
            {
                var answer = await wire.ReadAsync(ControlJsonContext.Default.Answer, closed);
                var response = Interlocked.Exchange(ref pending, null) ?? throw new InvalidDataException();
                response.SetResult(answer.Input);
            }
        }
        catch (Exception)
        {
            await disconnected.CancelAsync();
        }
    }

    private async Task SendAsync(HostEvent message)
    {
        using var timeout = new CancellationTokenSource(ControlProtocol.Timeout, clock);
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token, closed);
        await wire.WriteAsync(message, ControlJsonContext.Default.HostEvent, limit.Token);
    }

    private async Task SendEventsAsync()
    {
        try
        {
            await foreach (var batch in output.Reader.ReadAllAsync(closed))
            {
                lock (gate)
                {
                    if (tail == batch) tail = null;
                }
                await SendAsync(batch.Message);
            }
        }
        catch (Exception)
        {
            await disconnected.CancelAsync();
        }
    }

    private sealed class Batch(HostEvent first)
    {
        private StringBuilder? text;

        public HostEvent Message => text is null ? first : first with { Text = text.ToString() };

        public bool TryAppend(HostEvent message)
        {
            if (first.Kind != message.Kind || first.Text is null || message.Text is null ||
                (text?.Length ?? first.Text.Length) + message.Text.Length > Chunk) return false;
            (text ??= new StringBuilder(first.Text)).Append(message.Text);
            return true;
        }
    }

    private sealed class EventWriter(string kind, ControlSession session) : TextWriter
    {
        public override Encoding Encoding => Encoding.UTF8;
        public override void Write(char value) => Write(value.ToString());
        public override void WriteLine(string? value) => Write(value + NewLine);

        public override void Write(string? value)
        {
            foreach (var message in Split(value)) session.Emit(message);
        }

        public override async Task WriteLineAsync(string? value)
        {
            foreach (var message in Split(value + NewLine)) await session.EmitAsync(message);
        }

        private IEnumerable<HostEvent> Split(string? value)
        {
            if (value is null) yield break;
            for (var offset = 0; offset < value.Length;)
            {
                var size = Math.Min(Chunk, value.Length - offset);
                if (size == Chunk && char.IsHighSurrogate(value[offset + size - 1])) size--;
                yield return new HostEvent(kind, value.Substring(offset, size));
                offset += size;
            }
        }
    }
}
