using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Dialogs;

public sealed class SheetHeight(Adw.Dialog dialog, Gtk.Widget content, int width)
{
    private Gtk.Window? window;
    private bool fitting;

    public void Follow(Gtk.Window host, Bindings bindings)
    {
        window = host;
        if (host.GetSurface() is { } surface)
        {
            bindings.Notify(surface, "width", FitSoon);
        }

        Fit();
    }

    public void FitSoon()
    {
        if (fitting) return;
        fitting = true;
        GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_HIGH_IDLE, Guard.Source(() =>
        {
            fitting = false;
            Fit();
            return false;
        }));
    }

    public void Stop() => window = null;

    private void Fit()
    {
        if (window is null) return;
        var shown = window.GetWidth() is > 0 and var available ? Math.Min(width, available) : width;
        content.Measure(Gtk.Orientation.Vertical, shown, out _, out var natural, out _, out _);
        dialog.SetContentHeight(natural);
    }
}
