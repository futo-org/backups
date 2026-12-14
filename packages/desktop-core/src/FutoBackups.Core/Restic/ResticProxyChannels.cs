using System.ComponentModel;
using System.Globalization;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;

namespace FutoBackups.Core.Restic;

[SupportedOSPlatform("windows")]
public sealed class NamedPipeChannel : IResticProxyChannel
{
    private readonly NamedPipeServerStream server;
    private readonly NamedPipeClientStream child;

    private NamedPipeChannel(NamedPipeServerStream server, NamedPipeClientStream child)
    {
        this.server = server;
        this.child = child;
    }

    public Stream Stream => server;

    public string InheritChildEnd() => child.SafePipeHandle.DangerousGetHandle().ToInt64().ToString(CultureInfo.InvariantCulture);

    public static async Task<IResticProxyChannel> OpenAsync(CancellationToken cancellation)
    {
        var name = $"futo-backups-proxy-{Environment.ProcessId}-{Guid.NewGuid():N}";
        var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
        var connecting = server.WaitForConnectionAsync(cancellation);
        var child = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Anonymous, HandleInheritability.Inheritable);
        child.Connect(5000);
        await connecting;
        return new NamedPipeChannel(server, child);
    }

    public ValueTask ReleaseChildEndAsync() => child.DisposeAsync();

    public async ValueTask DisposeAsync()
    {
        await child.DisposeAsync();
        await server.DisposeAsync();
    }
}

[SupportedOSPlatform("linux")]
public sealed partial class SocketPairChannel : IResticProxyChannel
{
    private const int UnixDomain = 1;
    private const int StreamSocket = 1;
    private const int CloseOnExec = 0x80000;

    private readonly NetworkStream stream;
    private int childEnd;
    private int inheritableChildEnd = -1;

    private SocketPairChannel(NetworkStream stream, int childEnd)
    {
        this.stream = stream;
        this.childEnd = childEnd;
    }

    public Stream Stream => stream;

    public static Task<IResticProxyChannel> OpenAsync(CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        Span<int> ends = stackalloc int[2];
        if (SocketPair(UnixDomain, StreamSocket | CloseOnExec, 0, ends) != 0) throw new Win32Exception(Marshal.GetLastPInvokeError());
        var socket = new Socket(new SafeSocketHandle(ends[0], true));
        return Task.FromResult<IResticProxyChannel>(new SocketPairChannel(new NetworkStream(socket, true), ends[1]));
    }

    public string InheritChildEnd()
    {
        // dup leaves close-on-exec off, so the next spawn inherits this copy and nothing else from the pair.
        var inheritable = Duplicate(childEnd);
        if (inheritable < 0) throw new Win32Exception(Marshal.GetLastPInvokeError());
        inheritableChildEnd = inheritable;
        return inheritable.ToString(CultureInfo.InvariantCulture);
    }

    public ValueTask ReleaseChildEndAsync()
    {
        foreach (var end in new[] { Interlocked.Exchange(ref inheritableChildEnd, -1), Interlocked.Exchange(ref childEnd, -1) })
        {
            if (end >= 0)
            {
                Close(end);
            }
        }

        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await ReleaseChildEndAsync();
        await stream.DisposeAsync();
    }

    [LibraryImport("libc", EntryPoint = "socketpair", SetLastError = true)]
    private static partial int SocketPair(int domain, int type, int protocol, Span<int> ends);

    [LibraryImport("libc", EntryPoint = "dup", SetLastError = true)]
    private static partial int Duplicate(int descriptor);

    [LibraryImport("libc", EntryPoint = "close", SetLastError = true)]
    private static partial int Close(int descriptor);
}
