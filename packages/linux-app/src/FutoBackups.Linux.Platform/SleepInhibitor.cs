using FutoBackups.Linux.Platform.DBus;

using Microsoft.Win32.SafeHandles;

namespace FutoBackups.Linux.Platform;

public sealed class SleepInhibitor(Logind logind, PowerManagement desktop, GnomeSession gnome)
{
    private const string What = "sleep:idle";

    public IDisposable Inhibit(string who, string why)
    {
        var (handle, desktopCookie, gnomeCookie) = Task.Run(() => InhibitAsync(who, why)).GetAwaiter().GetResult();
        if (desktopCookie is not null || gnomeCookie is not null) return new DesktopHold(handle, desktop, desktopCookie, gnome, gnomeCookie);
        return handle ?? (IDisposable)new NothingInhibited();
    }

    private async Task<(SafeFileHandle? Handle, uint? DesktopCookie, uint? GnomeCookie)> InhibitAsync(string who, string why)
    {
        var sleep = logind.InhibitAsync(What, who, why, "block-weak", "block");
        var idle = desktop.InhibitAsync(who, why);
        var suspend = gnome.InhibitSuspendAsync(why);
        return (await sleep.ConfigureAwait(false), await idle.ConfigureAwait(false), await suspend.ConfigureAwait(false));
    }

    private sealed class DesktopHold(SafeFileHandle? handle, PowerManagement desktop, uint? desktopCookie, GnomeSession gnome, uint? gnomeCookie) : IDisposable
    {
        private int released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref released, 1) != 0) return;
            handle?.Dispose();
            if (desktopCookie is { } desktopHeld) _ = Task.Run(() => desktop.UnInhibitAsync(desktopHeld));
            if (gnomeCookie is { } gnomeHeld) _ = Task.Run(() => gnome.UninhibitAsync(gnomeHeld));
        }
    }

    private sealed class NothingInhibited : IDisposable
    {
        public void Dispose()
        {
        }
    }
}
