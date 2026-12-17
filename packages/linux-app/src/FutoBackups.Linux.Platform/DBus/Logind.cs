using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

public sealed class Logind(DBusConnection system, TimeSpan? replyTimeout = null)
{
    private const string Destination = "org.freedesktop.login1";
    private const string ManagerPath = "/org/freedesktop/login1";
    private const string ManagerInterface = "org.freedesktop.login1.Manager";
    private const string InvalidArgsError = "org.freedesktop.DBus.Error.InvalidArgs";

    private static readonly TimeSpan DefaultReplyTimeout = TimeSpan.FromSeconds(3);

    private readonly TimeSpan timeout = replyTimeout ?? DefaultReplyTimeout;

    private Task<SafeFileHandle>? unanswered;

    public async Task<SafeFileHandle?> InhibitAsync(string what, string who, string why, string mode, string? modeIfUnsupported = null)
    {
        if (Volatile.Read(ref unanswered) is { IsCompleted: false }) return null;
        var call = system.CallMethodAsync(Inhibit(what, who, why, mode), static (message, _) => message.GetBodyReader().ReadHandle<SafeFileHandle>(), null);
        try
        {
            return await call.WaitAsync(timeout).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            Volatile.Write(ref unanswered, call);
            _ = ReleaseWhenAnsweredAsync(call);
            return null;
        }
        catch (DBusErrorReplyException error) when (error.ErrorName == InvalidArgsError && modeIfUnsupported is not null)
        {
            return await InhibitAsync(what, who, why, modeIfUnsupported).ConfigureAwait(false);
        }
        catch (DBusExceptionBase)
        {
            return null;
        }
    }

    public ValueTask<IDisposable> WatchWakeAsync(Action woke) =>
        Bus.WatchSignalAsync(system, Destination, ManagerPath, ManagerInterface, "PrepareForSleep", static (message, _) => message.GetBodyReader().ReadBool(), goingToSleep =>
        {
            if (!goingToSleep)
            {
                woke();
            }
        });

    private static async Task ReleaseWhenAnsweredAsync(Task<SafeFileHandle> call)
    {
        try
        {
            (await call.ConfigureAwait(false)).Dispose();
        }
        catch (Exception error) when (error is DBusExceptionBase or ObjectDisposedException)
        {
        }
    }

    private MessageBuffer Inhibit(string what, string who, string why, string mode)
    {
        using var writer = system.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: Destination, path: ManagerPath, @interface: ManagerInterface, member: "Inhibit", signature: "ssss", flags: MessageFlags.None);
        writer.WriteString(what);
        writer.WriteString(who);
        writer.WriteString(why);
        writer.WriteString(mode);
        return writer.CreateMessage();
    }
}
