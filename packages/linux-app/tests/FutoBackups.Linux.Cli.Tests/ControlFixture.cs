using System.Net.Sockets;

using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;

namespace FutoBackups.Linux.Cli.Tests;

internal sealed class ControlFixture : IAsyncDisposable
{
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("control-");
    private readonly CancellationTokenSource stop = new();
    private Task? listening;

    public ControlFixture()
    {
        Profile = new Profile(Path.Join(root.FullName, "state"), Path.Join(root.FullName, "cache"), Path.Join(root.FullName, "run"));
        PathName = Path.Join(Profile.RuntimeDirectory, "control.sock");
    }

    public Profile Profile { get; }
    public string PathName { get; }
    public ManualClock Clock { get; } = new();
    public TerminalCapture Capture { get; } = new();
    public CommandTerminal Terminal => CommandTerminal.OutputOnly(Capture, TestContext.Current.CancellationToken);
    public ControlClient Client => new(PathName, _ => 0, Clock);
    public ControlServer Server => new(PathName, "1.2.3", _ => 0, Clock);

    public async Task StartAsync(HandleCommand handle, ControlServer? server = null)
    {
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        listening = (server ?? Server).RunAsync(handle, () => ready.SetResult(), stop.Token, stop.Token);
        await Task.WhenAny(listening, ready.Task).Unwrap();
    }

    public async Task<Socket> ConnectAsync()
    {
        var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await socket.ConnectAsync(new UnixDomainSocketEndPoint(PathName), TestContext.Current.CancellationToken);
        return socket;
    }

    public async ValueTask DisposeAsync()
    {
        await stop.CancelAsync();
        if (listening is not null) await listening;
        stop.Dispose();
        Capture.Dispose();
        root.Delete(recursive: true);
    }
}
