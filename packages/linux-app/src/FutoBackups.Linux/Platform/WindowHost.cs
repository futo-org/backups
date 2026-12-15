using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Platform;

public sealed class WindowHost
{
    public Adw.ApplicationWindow? Window { get; set; }

    public Action Show { get; set; } = () => { };

    public Gtk.Window? Visible => Window is { } window && window.GetVisible() ? window : null;

    public Gtk.Window? Parent(Adw.Application application) => application.GetActiveWindow() ?? Visible;

    public void WhenActiveWithin(uint milliseconds, Action<bool> settled)
    {
        if (Visible is not { } window)
        {
            settled(false);
            return;
        }

        if (window.GetIsActive())
        {
            settled(true);
            return;
        }

        var waiting = new Bindings();
        uint timeout = 0;
        void Settle(bool active)
        {
            waiting.Dispose();
            if (timeout != 0)
            {
                GLib.Functions.SourceRemove(timeout);
                timeout = 0;
            }

            settled(active);
        }

        waiting.Notify(window, "is-active", () =>
        {
            if (window.GetIsActive())
            {
                Settle(true);
            }
        });
        timeout = GLib.Functions.TimeoutAdd(GLib.Constants.PRIORITY_DEFAULT, milliseconds, Guard.Source(() =>
        {
            timeout = 0;
            Settle(false);
            return false;
        }));
    }
}
