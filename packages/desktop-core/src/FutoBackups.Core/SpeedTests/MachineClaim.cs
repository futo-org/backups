using System.Net.Sockets;

namespace FutoBackups.Core.SpeedTests;

public static class MachineClaim
{
    private const string Name = "futo-backups-speed-test";

    public static IDisposable? TryTake() => TryTake(Name);

    internal static IDisposable? TryTake(string name) => OperatingSystem.IsWindows() ? TryTakeOnWindows(name) : TryTakeOnLinux(name);

    private static EventWaitHandle? TryTakeOnWindows(string name)
    {
        try
        {
            var claim = new EventWaitHandle(false, EventResetMode.ManualReset, $@"Global\{name}", out var isFirst);
            if (isFirst) return claim;
            claim.Dispose();
            return null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or WaitHandleCannotBeOpenedException)
        {
            return null;
        }
    }

    private static Socket? TryTakeOnLinux(string name)
    {
        var claim = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        try
        {
            claim.Bind(new UnixDomainSocketEndPoint($"\0{name}"));
            return claim;
        }
        catch (SocketException)
        {
            claim.Dispose();
            return null;
        }
    }
}
