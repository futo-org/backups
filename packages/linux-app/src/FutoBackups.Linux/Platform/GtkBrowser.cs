using FutoBackups.Linux.Binding;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class GtkBrowser(Adw.Application application, WindowHost host) : IBrowser
{
    public void Open(Uri url) => _ = Guard.Task(LaunchAsync(url));

    public static string LaunchFailure(Uri url) => $"could not open a link to {url.Host}";

    private async Task LaunchAsync(Uri url)
    {
        try
        {
            await Gtk.UriLauncher.New(url.AbsoluteUri).LaunchAsync(host.Parent(application));
        }
        catch (GLib.GException error)
        {
            if (!error.Matches(Gtk.DialogError.Dismissed) && !error.Matches(Gtk.DialogError.Cancelled))
            {
                Log.Warn(LaunchFailure(url));
            }
        }
    }
}
