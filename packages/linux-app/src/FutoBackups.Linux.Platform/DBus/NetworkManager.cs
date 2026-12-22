using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

public sealed class NetworkManager(DBusConnection system, TimeSpan? callTimeout = null)
{
    public const string EthernetConnectionType = "802-3-ethernet";

    private const string Destination = "org.freedesktop.NetworkManager";
    private const string Path = "/org/freedesktop/NetworkManager";
    private const string Interface = "org.freedesktop.NetworkManager";

    private const uint Metered = 1;
    private const uint ProbablyMetered = 3;

    private readonly PendingProperty metered = new(system, Destination, Path, Interface, "Metered", callTimeout ?? PendingProperty.DefaultTimeout);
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

    public async Task<bool> IsMeteredAsync()
    {
        try
        {
            return (await metered.ReadAsync().ConfigureAwait(false)).GetUInt32() is Metered or ProbablyMetered;
        }
        catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
        {
            return false;
        }
    }

    public ValueTask<IDisposable> WatchAsync(Action changed) => Bus.WatchPropertiesAsync(system, Destination, Path, Interface, changed);
}
