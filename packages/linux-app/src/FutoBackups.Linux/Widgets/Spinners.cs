using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Widgets;

public static class Spinners
{
    public static Gtk.Widget Create(int size, string? label = null)
    {
        Gtk.Widget spinner = Versions.Adw(6) ? Adw.Spinner.New() : Gtk.Spinner.New();
        if (spinner is Gtk.Spinner legacy)
        {
            legacy.SetSpinning(true);
        }

        spinner.SetSizeRequest(size, size);
        if (label is not null)
        {
            A11y.Label(spinner, label);
        }
        else
        {
            A11y.Hidden(spinner);
        }

        return spinner;
    }
}
