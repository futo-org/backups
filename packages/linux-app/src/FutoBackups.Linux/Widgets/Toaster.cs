using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Widgets;

public static class Toaster
{
    public static Adw.Toast Plain(string title)
    {
        var toast = Adw.Toast.New(title);
        toast.SetUseMarkup(false);
        return toast;
    }

    public static void Add(Adw.ToastOverlay overlay, Adw.Toast toast)
    {
        toast.OnDismissed += (_, _) => NameDismissButtonsSoon(overlay);
        overlay.AddToast(toast);
        NameDismissButtonsSoon(overlay);
    }

    private static void NameDismissButtonsSoon(Adw.ToastOverlay overlay) =>
        GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT, Guard.Source(() =>
        {
            NameDismissButtons(overlay);
            return false;
        }));

    private static void NameDismissButtons(Adw.ToastOverlay overlay)
    {
        var content = overlay.GetChild();
        for (var child = overlay.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            if (child == content) continue;
            foreach (var button in Buttons(child).Where(button => button.GetIconName() == LinuxIcons.Dismiss[0]))
            {
                A11y.Label(button, Text.CommonDismiss);
            }
        }
    }

    private static IEnumerable<Gtk.Button> Buttons(Gtk.Widget root)
    {
        if (root is Gtk.Button button) yield return button;
        for (var child = root.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            foreach (var inner in Buttons(child))
            {
                yield return inner;
            }
        }
    }
}
