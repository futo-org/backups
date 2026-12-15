namespace FutoBackups.Linux.Binding;

public sealed class FocusReturn(Gtk.Widget origin)
{
    private bool armed;
    private Gtk.Widget? left;

    public void Arm()
    {
        armed = origin.IsFocus();
        left = origin;
    }

    public void Leave(Action disable)
    {
        Arm();
        disable();
        Displaced();
    }

    public void Displaced()
    {
        if (armed && left == origin)
        {
            left = Focus();
        }
    }

    public void Return(Gtk.Widget target)
    {
        if (!armed) return;
        armed = false;
        var now = Focus();
        if (now == origin || now == left)
        {
            target.GrabFocus();
        }
    }

    private Gtk.Widget? Focus() => (origin.GetRoot() as Gtk.Window)?.GetFocus();
}
