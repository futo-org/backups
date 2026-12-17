namespace FutoBackups.Linux.Binding;

public static class Versions
{
    public static bool Adw(uint minor) => global::Adw.Functions.GetMinorVersion() >= minor;

    public static bool Gtk(uint minor) => global::Gtk.Functions.GetMinorVersion() >= minor;

    public static bool GLib(uint minor) => global::GLib.Functions.CheckVersion(2, minor, 0) is null;

    public static string Runtime =>
        $"GTK {(global::Gtk.Functions.GetMajorVersion())}.{(global::Gtk.Functions.GetMinorVersion())}.{(global::Gtk.Functions.GetMicroVersion())}, libadwaita {(global::Adw.Functions.GetMajorVersion())}.{(global::Adw.Functions.GetMinorVersion())}.{(global::Adw.Functions.GetMicroVersion())}";
}
