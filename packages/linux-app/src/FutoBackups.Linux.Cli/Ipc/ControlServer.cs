using System.Net.Sockets;

using FutoBackups.Linux.Cli.Service;

namespace FutoBackups.Linux.Cli.Ipc;

internal sealed class ControlServer(string path, string version, Func<Socket, uint> peerUser, TimeProvider clock)
{
    private const int Capacity = 32;

    public async Task RunAsync(HandleCommand handle, Action listening, CancellationToken stop, CancellationToken abort)
    {
        ServicePaths.PrepareSocket(path);
        using var listener = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        listener.Bind(new UnixDomainSocketEndPoint(path));
        var clients = new List<Task>();
        try
        {
            File.SetUnixFileMode(path, CliConstants.PrivateFileMode);
            listener.Listen(Capacity);
            listening();
            while (true)
            {
                var socket = await listener.AcceptAsync(stop);
                clients.RemoveAll(client => client.IsCompleted);
                if (clients.Count == Capacity) socket.Dispose();
                else clients.Add(ServeAsync(socket, handle, abort));
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested)
        {
        }
        finally
        {
            listener.Dispose();
            await Task.WhenAll(clients);
        }
    }

    private async Task ServeAsync(Socket socket, HandleCommand handle, CancellationToken abort)
    {
        using (socket)
        {
            try
            {
                if (peerUser(socket) != CliConstants.RootUserId) return;
                using var stream = new NetworkStream(socket);
                var wire = new ControlProtocol(stream);
                using var disconnected = CancellationTokenSource.CreateLinkedTokenSource(abort);
                using var registration = disconnected.Token.Register(socket.Dispose);
                var request = await OpenAsync(wire, abort);
                if (request.Arguments.Any(argument => argument is null || argument.Contains('\0'))) return;
                await new ControlSession(wire, clock, disconnected).RunAsync(request, handle);
            }
            catch (Exception)
            {
            }
        }
    }

    private async Task<HostRequest> OpenAsync(ControlProtocol wire, CancellationToken abort)
    {
        using var timeout = new CancellationTokenSource(ControlProtocol.Timeout, clock);
        using var opening = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token, abort);
        var json = ControlJsonContext.Default;
        await wire.WriteAsync(new Greeting(new Hello(ControlProtocol.Version, version)), json.Greeting, opening.Token);
        return await wire.ReadAsync(json.HostRequest, opening.Token);
    }
}
