using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

public sealed class GnomeSession(DBusConnection session, string appId, TimeSpan? replyTimeout = null)
{
    private const string Destination = "org.gnome.SessionManager";
    private const string ManagerPath = "/org/gnome/SessionManager";
    private const string ManagerInterface = "org.gnome.SessionManager";
    private const uint NoToplevelWindow = 0;

    // gsd-power asks logind for its automatic suspend as this user, which a block-weak lock lets through, so only this flag holds
    // it off. The idle flag (8) would also stop the screen dimming, blanking and locking. Before GNOME 50 the session backs this
    // flag with a logind block lock, which from systemd 257 also refuses the user's own suspend without a password.
    private const uint SuspendFlag = 4;

    private readonly CookieInhibitor inhibitor = new(session, replyTimeout, Uninhibit);

    public Task<uint?> InhibitSuspendAsync(string reason) => inhibitor.InhibitAsync(connection => Inhibit(connection, appId, reason));

    public Task UninhibitAsync(uint cookie) => inhibitor.UnInhibitAsync(cookie);

    private static MessageBuffer Inhibit(DBusConnection connection, string appId, string reason)
    {
        using var writer = connection.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: Destination, path: ManagerPath, @interface: ManagerInterface, member: "Inhibit", signature: "susu", flags: MessageFlags.NoAutoStart);
        writer.WriteString(appId);
        writer.WriteUInt32(NoToplevelWindow);
        writer.WriteString(reason);
        writer.WriteUInt32(SuspendFlag);
        return writer.CreateMessage();
    }

    private static MessageBuffer Uninhibit(DBusConnection connection, uint cookie)
    {
        using var writer = connection.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: Destination, path: ManagerPath, @interface: ManagerInterface, member: "Uninhibit", signature: "u", flags: MessageFlags.NoAutoStart);
        writer.WriteUInt32(cookie);
        return writer.CreateMessage();
    }
}
