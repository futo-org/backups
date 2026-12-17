namespace FutoBackups.Linux.Binding;

public static class Motion
{
    public static bool AnimationsEnabled(Gtk.Settings settings) =>
        settings.GtkEnableAnimations && !(Versions.Gtk(22) && settings.GtkInterfaceReducedMotion == Gtk.ReducedMotion.Reduce);

    public static void Watch(Bindings bindings, Gtk.Settings settings, Action changed)
    {
        bindings.Notify(settings, "gtk-enable-animations", changed);
        if (Versions.Gtk(22))
        {
            bindings.Notify(settings, "gtk-interface-reduced-motion", changed);
        }
    }
}
