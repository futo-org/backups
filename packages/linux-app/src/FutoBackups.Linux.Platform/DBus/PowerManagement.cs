using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

public sealed class PowerManagement(DBusConnection session, TimeSpan? replyTimeout = null)
{
    private const string Destination = "org.freedesktop.PowerManagement";
    private const string InhibitPath = "/org/freedesktop/PowerManagement/Inhibit";
    private const string InhibitInterface = "org.freedesktop.PowerManagement.Inhibit";

    private readonly CookieInhibitor inhibitor = new(session, replyTimeout, UnInhibit);

    public Task<uint?> InhibitAsync(string application, string reason) => inhibitor.InhibitAsync(connection => Inhibit(connection, application, reason));

    public Task UnInhibitAsync(uint cookie) => inhibitor.UnInhibitAsync(cookie);

    private static MessageBuffer Inhibit(DBusConnection connection, string application, string reason)
    {
        using var writer = connection.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: Destination, path: InhibitPath, @interface: InhibitInterface, member: "Inhibit", signature: "ss", flags: MessageFlags.NoAutoStart);
        writer.WriteString(application);
        writer.WriteString(reason);
        return writer.CreateMessage();
    }

    private static MessageBuffer UnInhibit(DBusConnection connection, uint cookie)
    {
        using var writer = connection.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: Destination, path: InhibitPath, @interface: InhibitInterface, member: "UnInhibit", signature: "u", flags: MessageFlags.NoAutoStart);
        writer.WriteUInt32(cookie);
        return writer.CreateMessage();
    }
}
