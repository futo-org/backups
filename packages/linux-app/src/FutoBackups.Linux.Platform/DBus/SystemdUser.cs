using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

public sealed class SystemdUser(DBusConnection session, TimeSpan? callTimeout = null)
{
    public const string Destination = "org.freedesktop.systemd1";
    public const string ManagerPath = "/org/freedesktop/systemd1";
    public const string ManagerInterface = "org.freedesktop.systemd1.Manager";
    public const string UnitInterface = "org.freedesktop.systemd1.Unit";

    private readonly TimeSpan timeout = callTimeout ?? PendingProperty.DefaultTimeout;

    public async Task<bool> IsActiveAsync(string unit)
    {
        try
        {
            var path = await session.CallMethodAsync(GetUnit(unit), static (message, _) => message.GetBodyReader().ReadObjectPathAsString(), null).WaitAsync(timeout).ConfigureAwait(false);
            var state = await Bus.GetPropertyAsync(session, Destination, path, UnitInterface, "ActiveState").WaitAsync(timeout).ConfigureAwait(false);
            return state.Type == VariantValueType.String && state.GetString() is "active" or "activating" or "reloading";
        }
        catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
        {
            return false;
        }
    }

    private MessageBuffer GetUnit(string unit)
    {
        using var writer = session.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: Destination, path: ManagerPath, @interface: ManagerInterface, member: "GetUnit", signature: "s", flags: MessageFlags.NoAutoStart);
        writer.WriteString(unit);
        return writer.CreateMessage();
    }
}
