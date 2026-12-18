using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.DBus;

// An inhibitor a session service grants with a cookie. A service that misses the deadline is not asked again until it answers,
// and the cookie it sends late is handed back.
internal sealed class CookieInhibitor(DBusConnection session, TimeSpan? replyTimeout, Func<DBusConnection, uint, MessageBuffer> unInhibit)
{
    private static readonly TimeSpan DefaultReplyTimeout = TimeSpan.FromSeconds(3);

    private readonly TimeSpan timeout = replyTimeout ?? DefaultReplyTimeout;

    private Task<uint>? unanswered;

    public async Task<uint?> InhibitAsync(Func<DBusConnection, MessageBuffer> inhibit)
    {
        if (Volatile.Read(ref unanswered) is { IsCompleted: false }) return null;
        var call = session.CallMethodAsync(inhibit(session), static (message, _) => message.GetBodyReader().ReadUInt32(), null);
        try
        {
            return await call.WaitAsync(timeout).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            Volatile.Write(ref unanswered, call);
            _ = UnInhibitWhenAnsweredAsync(call);
            return null;
        }
        catch (DBusExceptionBase)
        {
            return null;
        }
    }

    public async Task UnInhibitAsync(uint cookie)
    {
        try
        {
            await SendUnInhibitAsync(cookie).WaitAsync(timeout).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
        }
    }

    private async Task SendUnInhibitAsync(uint cookie)
    {
        try
        {
            await session.CallMethodAsync(unInhibit(session, cookie)).ConfigureAwait(false);
        }
        catch (Exception error) when (error is DBusExceptionBase or ObjectDisposedException)
        {
        }
    }

    private async Task UnInhibitWhenAnsweredAsync(Task<uint> call)
    {
        uint cookie;
        try
        {
            cookie = await call.ConfigureAwait(false);
        }
        catch (Exception error) when (error is DBusExceptionBase or ObjectDisposedException)
        {
            return;
        }

        await UnInhibitAsync(cookie).ConfigureAwait(false);
    }
}
