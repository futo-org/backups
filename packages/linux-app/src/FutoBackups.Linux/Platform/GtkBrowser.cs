using FutoBackups.Linux.Binding;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class GtkBrowser(Adw.Application application, WindowHost host) : IBrowser
{
    public const string SoftwareCentre = "appstream:" + LinuxApp.Id;

    public static readonly Uri InstallHelp = new(Links.Help, "/getting-started/linux");

    public void Open(Uri url) => _ = Guard.Task(LaunchAsync(url));

    public void OpenSoftware() => _ = Guard.Task(OpenSoftwareAsync());

    public static string LaunchFailure(Uri url) => $"could not open a link to {url.Host}";

    public async Task<bool> LaunchAsync(Uri url)
    {
        try
        {
            await Gtk.UriLauncher.New(url.AbsoluteUri).LaunchAsync(host.Parent(application));
            return true;
        }
        catch (GLib.GException error)
        {
            if (!Dismissed(error))
            {
                Log.Warn(LaunchFailure(url));
            }

            return false;
        }
    }

    private static bool Dismissed(GLib.GException error) => error.Matches(Gtk.DialogError.Dismissed) || error.Matches(Gtk.DialogError.Cancelled);

    private async Task OpenSoftwareAsync()
    {
        try
        {
            await Gtk.UriLauncher.New(SoftwareCentre).LaunchAsync(host.Parent(application));
        }
        catch (GLib.GException error)
        {
            if (Dismissed(error)) return;
            Log.Warn("could not open the software centre");
            Open(InstallHelp);
        }
    }
}
