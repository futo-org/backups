using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

using XenoAtom.Terminal;
using XenoAtom.Terminal.UI;
using XenoAtom.Terminal.UI.Hosting;

namespace FutoBackups.Linux.Cli.Service;

internal interface IDashboardScreen
{
    bool Available { get; }
    void UsePlainOutput();
    TerminalSession Open();
}

internal sealed class Dashboard(ITerminal terminal, IDashboardScreen screen, RunCommand run, TimeProvider clock)
{
    public static bool Supports(string? term) => !string.IsNullOrWhiteSpace(term) &&
        !term.Equals(Verbs.Dumb, StringComparison.OrdinalIgnoreCase) && !term.Equals(Verbs.Unknown, StringComparison.OrdinalIgnoreCase);

    public static string[] StatusArguments(CommandLine command, bool watch)
    {
        var arguments = new List<string> { Verbs.Status };
        if (watch || command.Json) arguments.Add(Verbs.Json);
        else if (command.NonInteractive) arguments.Add(Verbs.NonInteractive);
        if (watch) arguments.Add(Verbs.Follow);
        if (command.Has(Verbs.Check)) arguments.Add(Verbs.Check);
        if (command.Value(Verbs.Wait) is { } wait) arguments.AddRange([Verbs.Wait, wait]);
        foreach (var name in command.Values(Verbs.Backup)) arguments.AddRange([Verbs.Backup, name]);
        return [.. arguments];
    }

    public async Task<int?> WatchAsync(CommandLine command, CancellationToken cancellation)
    {
        while (!cancellation.IsCancellationRequested)
        {
            string[]? foreground = null;
            using (var session = screen.Open())
            {
                var instance = session.Instance;
                if (instance.Capabilities is not { AnsiEnabled: true, SupportsAlternateScreen: true, SupportsRawMode: true, SupportsCursorPositionSet: true }
                    || instance.Size is { Columns: < 40 } or { Rows: < 12 }) return null;

                await using var client = new DashboardClient(run, command, cancellation);
                var view = new BackupWindow(client.Execute, client.Refresh, args => foreground = args, clock);
                await using var app = new TerminalApp(view.Root, instance, new TerminalAppOptions { HostKind = TerminalHostKind.Fullscreen });
                using var mode = instance.UseRawMode();
                client.Start(app.Post, view.Update, view.Notify);
                try
                {
                    app.Run(cancellation);
                }
                finally
                {
                    await instance.StopInputAsync(CancellationToken.None);
                }
            }

            if (cancellation.IsCancellationRequested) break;
            if (foreground is null) return ExitCode.Done;
            var parsed = CommandLine.Parse(foreground);
            if (parsed.Error is { } error) terminal.Error.WriteLine(error);
            else await run(foreground, parsed, new CommandTerminal(terminal.Output, terminal.Error, true, false, terminal.ReadAsync, cancellation));
            if (cancellation.IsCancellationRequested) break;
            terminal.Error.WriteLine(Text.CliTuiReturn);
            if (await terminal.ReadAsync(InputKind.Line) is null) return ExitCode.Done;
        }

        return ExitCode.Cancelled;
    }
}

internal sealed record DashboardReply(int Exit, string? Document, string? Error)
{
    public T Read<T>(JsonTypeInfo<ResultDocument<T>> type) =>
        (JsonSerializer.Deserialize(Document ?? throw new JsonException(), type) ?? throw new JsonException()).Result;
}

internal sealed class DashboardClient(RunCommand run, CommandLine command, CancellationToken cancellation) : IAsyncDisposable
{
    private readonly CancellationTokenSource stop = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
    private readonly List<Task> pending = [];
    private Action<Action> post = null!;
    private Action<StatusResult, bool> update = null!;
    private Action<string> notify = null!;
    private CancellationTokenSource? subscription;

    public void Start(Action<Action> dispatch, Action<StatusResult, bool> status, Action<string> message)
    {
        post = dispatch;
        update = status;
        notify = message;
        Refresh();
    }

    public void Refresh()
    {
        subscription?.Cancel();
        subscription?.Dispose();
        subscription = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        var token = subscription.Token;
        Track(WatchAsync(token));

        async Task WatchAsync(CancellationToken token)
        {
            StatusResult? latest = null;
            var reply = await SendAsync(Dashboard.StatusArguments(command, true), token, line =>
            {
                var state = JsonSerializer.Deserialize(line, CliJsonContext.Default.Status)?.Result ?? throw new JsonException();
                latest = state;
                post(() => { if (!token.IsCancellationRequested) update(state, state.SetUp); });
            }).ConfigureAwait(false);
            if (token.IsCancellationRequested) return;
            if (latest is null && reply.Exit == ExitCode.Failed)
            {
                var local = Dashboard.StatusArguments(command, false);
                reply = await SendAsync([.. local, Verbs.Json], token).ConfigureAwait(false);
            }

            post(() =>
            {
                if (token.IsCancellationRequested) return;
                if (latest is { SetUp: false }) return;
                if (latest is null && reply.Document is not null) update(reply.Read(CliJsonContext.Default.Status), false);
                else
                {
                    if (latest is not null) update(latest, false);
                    notify(reply.Error ?? Text.CliTuiDisconnected);
                }
            });
        }
    }

    public void Execute(string[] args, Action<DashboardReply> completed) => Track(ExecuteAsync(args, completed));

    private async Task ExecuteAsync(string[] args, Action<DashboardReply> completed)
    {
        var reply = await SendAsync([Verbs.Json, .. args], stop.Token).ConfigureAwait(false);
        if (!stop.IsCancellationRequested) post(() => completed(reply));
    }

    private void Track(Task task)
    {
        pending.RemoveAll(item => item.IsCompletedSuccessfully);
        pending.Add(task);
    }

    private Task<DashboardReply> SendAsync(string[] args, CancellationToken token, Action<string>? stream = null) =>
        Task.Run(() => Host.Dispatcher.Run(async () =>
        {
            var parsed = CommandLine.Parse(args);
            if (parsed.Error is { } error) return new DashboardReply(ExitCode.Usage, null, error);
            using var output = new ReplyWriter(stream);
            var io = new CommandTerminal(output, TextWriter.Null, false, false, _ => throw new InvalidOperationException(), token);
            try
            {
                var exit = await run(args, parsed, io);
                return new DashboardReply(exit, output.Result, output.Error);
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested)
            {
                return new DashboardReply(ExitCode.Cancelled, null, Text.CliCancelled);
            }
            catch (Exception)
            {
                return new DashboardReply(ExitCode.Failed, null, Text.CliCommandFailed);
            }
        }), CancellationToken.None);

    public async ValueTask DisposeAsync()
    {
        await stop.CancelAsync();
        await Task.WhenAll(pending);
        subscription?.Dispose();
        stop.Dispose();
    }

    private sealed class ReplyWriter(Action<string>? stream) : StringWriter(CultureInfo.InvariantCulture)
    {
        public string? Result { get; private set; }
        public string? Error { get; private set; }
        public override void WriteLine(string? value) => Write(value + "\n");

        public override void Write(string? value)
        {
            var buffer = GetStringBuilder();
            var rest = value.AsSpan();
            while (rest.IndexOf('\n') is var end && end >= 0)
            {
                var line = buffer.Append(rest[..end]).ToString();
                buffer.Clear();
                using var document = JsonDocument.Parse(line);
                var root = document.RootElement;
                if (root.TryGetProperty(Verbs.Error, out var error)) Error = error.GetProperty(Verbs.Message).GetString();
                else if (root.TryGetProperty(Verbs.Result, out _))
                {
                    if (stream is null) Result = line;
                    else stream(line);
                }

                rest = rest[(end + 1)..];
            }
            buffer.Append(rest);
        }
    }
}
