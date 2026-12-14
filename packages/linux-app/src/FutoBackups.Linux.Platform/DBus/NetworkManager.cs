using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

public sealed class NetworkManager(DBusConnection system, TimeSpan? callTimeout = null)
{
    public const string EthernetConnectionType = "802-3-ethernet";

    private const string Destination = "org.freedesktop.NetworkManager";
    private const string Path = "/org/freedesktop/NetworkManager";
    private const string Interface = "org.freedesktop.NetworkManager";

    private readonly PendingProperty primaryConnectionType = new(system, Destination, Path, Interface, "PrimaryConnectionType", callTimeout ?? PendingProperty.DefaultTimeout);

    public async Task<string?> PrimaryConnectionTypeAsync()
    {
        try
        {
            return (await primaryConnectionType.ReadAsync().ConfigureAwait(false)).GetString();
        }
        catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
        {
            return null;
        }
    }

    public ValueTask<IDisposable> WatchAsync(Action changed) => Bus.WatchPropertiesAsync(system, Destination, Path, Interface, changed);
}
