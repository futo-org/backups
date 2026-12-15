namespace FutoBackups.Linux.Platform;

public sealed class WindowHost
{
    public Adw.ApplicationWindow? Window { get; set; }

    public Action Show { get; set; } = () => { };

    public Gtk.Window? Visible => Window is { } window && window.GetVisible() ? window : null;

    public Gtk.Window? Parent(Adw.Application application) => application.GetActiveWindow() ?? Visible;
}
