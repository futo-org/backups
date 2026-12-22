using System.Net.Sockets;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Ipc;

internal sealed class ControlClient(string path, Func<Socket, uint> peerUser, TimeProvider clock)
{
    public async Task<int?> TryExecuteAsync(string[] arguments, CommandTerminal terminal)
    {
        using var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        var cancellation = terminal.Disconnected;
        using var timeout = new CancellationTokenSource(ControlProtocol.Timeout, clock);
        using var opening = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token, cancellation);
        try
        {
            await socket.ConnectAsync(new UnixDomainSocketEndPoint(path), opening.Token);
        }
        catch (SocketException error) when (error.SocketErrorCode is SocketError.ConnectionRefused or SocketError.AddressNotAvailable || error.NativeErrorCode == 2)
        {
            return null;
        }

        if (peerUser(socket) != CliConstants.RootUserId) throw new UnauthorizedAccessException();
        using var stream = new NetworkStream(socket);
        var wire = new ControlProtocol(stream);
        var json = ControlJsonContext.Default;
        var greeting = await wire.ReadAsync(json.Greeting, opening.Token);
        var command = CommandLine.Parse(arguments);
        if (greeting.Hello.Protocol != ControlProtocol.Version) return Incompatible(command, terminal);
        var request = new HostRequest(ControlProtocol.Version, arguments, terminal.Interactive && !command.NonInteractive, terminal.StandardInput);
        await wire.WriteAsync(request, json.HostRequest, opening.Token);

        try
        {
            return await ReceiveAsync();
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested && command.Verb is Verbs.Run or Verbs.Restore)
        {
            if (command.Json) JsonRenderer.Error(terminal.Output, Verbs.Cancelled, Text.CliBackupContinues);
            else terminal.Error.WriteLine(Text.CliBackupContinues);
            return ExitCode.Cancelled;
        }
        catch (OperationCanceledException) when (command.Verb == Verbs.SpeedTest && request.Interactive)
        {
            terminal.Error.WriteLine();
            throw;
        }

        async Task<int> ReceiveAsync()
        {
            while (true)
            {
                var message = await wire.ReadAsync(json.HostEvent, cancellation);
                switch (message.Kind)
                {
                    case ControlProtocol.Output:
                    case ControlProtocol.Error:
                        var writer = message.Kind == ControlProtocol.Output ? terminal.Output : terminal.Error;
                        writer.Write(message.Text ?? throw new InvalidDataException());
                        writer.Flush();
                        break;
                    case ControlProtocol.Line when request.Interactive:
                    case ControlProtocol.Hidden when request.Interactive:
                    case ControlProtocol.StandardInput when request.StandardInput:
                        var kind = message.Kind switch
                        {
                            ControlProtocol.Line => InputKind.Line,
                            ControlProtocol.Hidden => InputKind.Hidden,
                            _ => InputKind.StandardInput,
                        };
                        var answer = await terminal.ReadAsync(kind);
                        await wire.WriteAsync(new Answer(answer), json.Answer, cancellation);
                        break;
                    case ControlProtocol.Setup when command.Verb == Verbs.Setup && terminal.Setup is null && message.Setup is not null:
                        terminal.Setup = message.Setup;
                        break;
                    case ControlProtocol.Result when message.Exit is >= ExitCode.Done and <= ExitCode.Cancelled:
                        return message.Exit.Value;
                    case ControlProtocol.Incompatible:
                        return Incompatible(command, terminal);
                    default:
                        throw new InvalidDataException();
                }
            }
        }
    }

    private static int Incompatible(CommandLine command, CommandTerminal terminal)
    {
        if (command.Json) JsonRenderer.Error(terminal.Output, Verbs.Failed, Text.CliServiceIncompatible);
        else terminal.Error.WriteLine(Text.CliServiceIncompatible);
        return ExitCode.Busy;
    }
}
