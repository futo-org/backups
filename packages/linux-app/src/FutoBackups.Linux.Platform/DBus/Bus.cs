using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

internal static class Bus
{
    public const string PropertiesInterface = "org.freedesktop.DBus.Properties";
    public const string DaemonName = "org.freedesktop.DBus";
    public const string DaemonPath = "/org/freedesktop/DBus";

    public static Task<VariantValue> GetPropertyAsync(DBusConnection connection, string destination, string path, string @interface, string property) =>
        connection.CallMethodAsync(PropertyGet(connection, destination, path, @interface, property), static (message, _) => message.GetBodyReader().ReadVariantValue(), null);

    public static Task<bool> NameHasOwnerAsync(DBusConnection connection, string name) =>
        CallDaemonAsync(connection, "NameHasOwner", name, static (message, _) => message.GetBodyReader().ReadBool());

    public static Task<T> CallDaemonAsync<T>(DBusConnection connection, string member, string name, MessageValueReader<T> reader) =>
        connection.CallMethodAsync(DaemonCall(connection, member, name), reader, null);

    public static ValueTask<IDisposable> WatchPropertiesAsync(DBusConnection connection, string destination, string path, string @interface, Action changed) =>
        connection.WatchPropertiesChangedAsync(
            destination,
            path,
            @interface,
            static (message, _) => message.GetBodyReader().ReadString(),
            (Notification<string> notification) =>
            {
                if (notification.HasValue)
                {
                    changed();
                }
            },
            ObserverFlags.None,
            false,
            null);

    public static ValueTask<IDisposable> WatchSignalAsync<T>(DBusConnection connection, string sender, string path, string @interface, string member, MessageValueReader<T> reader, Action<T> received) =>
        connection.WatchSignalAsync(
            sender,
            path,
            @interface,
            member,
            reader,
            (Notification<T> notification) =>
            {
                if (notification.HasValue)
                {
                    received(notification.Value);
                }
            },
            ObserverFlags.None,
            false,
            null);

    internal static MessageBuffer PropertyGet(DBusConnection connection, string destination, string path, string @interface, string property)
    {
        using var writer = connection.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: destination, path: path, @interface: PropertiesInterface, member: "Get", signature: "ss", flags: MessageFlags.None);
        writer.WriteString(@interface);
        writer.WriteString(property);
        return writer.CreateMessage();
    }

    private static MessageBuffer DaemonCall(DBusConnection connection, string member, string name)
    {
        using var writer = connection.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: DaemonName, path: DaemonPath, @interface: DaemonName, member: member, signature: "s", flags: MessageFlags.None);
        writer.WriteString(name);
        return writer.CreateMessage();
    }
}
