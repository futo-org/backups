using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class GtkFileReveal(WindowHost host) : IFileReveal
{
    public Task OpenFolderAsync(string folder) => LaunchAsync(Gtk.FileLauncher.New(Gio.FileHelper.NewForPath(NearestExisting(folder))), false);

    public Task RevealAsync(string path) => File.Exists(path) || Directory.Exists(path)
        ? LaunchAsync(Gtk.FileLauncher.New(Gio.FileHelper.NewForPath(path)), true)
        : OpenFolderAsync(path);

    public static string NearestExisting(string path)
    {
        var current = path;
        while (!Directory.Exists(current) && Path.GetDirectoryName(current) is { Length: > 0 } parent && parent != current)
        {
            current = parent;
        }

        return Directory.Exists(current) ? current : "/";
    }

    private async Task LaunchAsync(Gtk.FileLauncher launcher, bool containingFolder)
    {
        try
        {
            if (containingFolder)
            {
                await launcher.OpenContainingFolderAsync(host.Visible);
            }
            else
            {
                await launcher.LaunchAsync(host.Visible);
            }
        }
        catch (GLib.GException error)
        {
            if (!error.Matches(Gtk.DialogError.Dismissed) && !error.Matches(Gtk.DialogError.Cancelled))
            {
                Log.Warn($"the file manager failed: {error.Message}");
            }
        }
    }
}
