using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

public sealed class UPower(DBusConnection system, TimeSpan? callTimeout = null)
{
    private const string Destination = "org.freedesktop.UPower";
    private const string Path = "/org/freedesktop/UPower";
    private const string Interface = "org.freedesktop.UPower";

    private readonly PendingProperty onBattery = new(system, Destination, Path, Interface, "OnBattery", callTimeout ?? PendingProperty.DefaultTimeout);

    public async Task<bool?> OnBatteryAsync()
    {
        try
        {
            return (await onBattery.ReadAsync().ConfigureAwait(false)).GetBool();
        }
        catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
        {
            return null;
        }
    }

    public ValueTask<IDisposable> WatchAsync(Action changed) => Bus.WatchPropertiesAsync(system, Destination, Path, Interface, changed);
}
