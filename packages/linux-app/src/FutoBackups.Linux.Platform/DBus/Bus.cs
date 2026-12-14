using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

internal static class Bus
{
    public const string PropertiesInterface = "org.freedesktop.DBus.Properties";

    public static Task<VariantValue> GetPropertyAsync(DBusConnection connection, string destination, string path, string @interface, string property) =>
        connection.CallMethodAsync(PropertyGet(connection, destination, path, @interface, property), static (message, _) => message.GetBodyReader().ReadVariantValue(), null);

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

    private static MessageBuffer PropertyGet(DBusConnection connection, string destination, string path, string @interface, string property)
    {
        using var writer = connection.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: destination, path: path, @interface: PropertiesInterface, member: "Get", signature: "ss", flags: MessageFlags.None);
        writer.WriteString(@interface);
        writer.WriteString(property);
        return writer.CreateMessage();
    }
}
