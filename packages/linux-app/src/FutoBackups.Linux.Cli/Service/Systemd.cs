using System.Net.Sockets;
using System.Text;

namespace FutoBackups.Linux.Cli.Service;

internal static class Systemd
{
    public const string Ready = "READY=1";
    public const string Stopping = "STOPPING=1";

    public static void Notify(string? address, string message)
    {
        if (string.IsNullOrEmpty(address)) return;
        if (address[0] == '@') address = '\0' + address[1..];
        else if (address[0] != '/') throw new InvalidDataException();
        using var socket = new Socket(AddressFamily.Unix, SocketType.Dgram, ProtocolType.Unspecified) { Blocking = false };
        socket.SendTo(Encoding.UTF8.GetBytes(message), new UnixDomainSocketEndPoint(address));
    }
}
