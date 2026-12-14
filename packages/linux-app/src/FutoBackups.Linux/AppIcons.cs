namespace FutoBackups.Linux;

public static class AppIcons
{
    public static void Register()
    {
        if (Gdk.Display.GetDefault() is not { } display) return;
        var bundled = Path.Combine(AppContext.BaseDirectory, "icons");
        if (Directory.Exists(bundled))
        {
            Gtk.IconTheme.GetForDisplay(display).AddSearchPath(bundled);
        }
    }
}
