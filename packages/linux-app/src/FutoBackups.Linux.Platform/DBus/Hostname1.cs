using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

public sealed class Hostname1(DBusConnection system, TimeSpan? callTimeout = null)
{
    private const string Destination = "org.freedesktop.hostname1";
    private const string Path = "/org/freedesktop/hostname1";
    private const string Interface = "org.freedesktop.hostname1";

    private readonly TimeSpan timeout = callTimeout ?? PendingProperty.DefaultTimeout;

    public async Task<string> ComputerNameAsync()
    {
        foreach (var property in new[] { "PrettyHostname", "StaticHostname", "Hostname" })
        {
            try
            {
                var name = (await Bus.GetPropertyAsync(system, Destination, Path, Interface, property).WaitAsync(timeout).ConfigureAwait(false)).GetString().Trim();
                if (name.Length > 0) return name;
            }
            catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
            {
                break;
            }
        }

        return Environment.MachineName;
    }
}
