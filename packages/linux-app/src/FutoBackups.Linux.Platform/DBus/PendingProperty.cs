using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

internal sealed class PendingProperty(DBusConnection connection, string destination, string path, string @interface, string property, TimeSpan timeout)
{
    public static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(5);

    private readonly Lock gate = new();
    private Task<VariantValue>? call;

    public Task<VariantValue> ReadAsync()
    {
        lock (gate)
        {
            if (call is null || call.IsCompleted)
            {
                call = Bus.GetPropertyAsync(connection, destination, path, @interface, property);
            }

            return call.WaitAsync(timeout);
        }
    }
}
