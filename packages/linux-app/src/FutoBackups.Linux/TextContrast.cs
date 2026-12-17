using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux;

public sealed class TextContrast : IDisposable
{
    public const string Stylesheet = "/org/futo/Backups/secondary-text.css";

    private readonly Gdk.Display display;
    private readonly Adw.StyleManager styles;
    private readonly Gtk.CssProvider provider = Gtk.CssProvider.New();
    private readonly Bindings bindings = new();
    private bool applied;

    private TextContrast(Gdk.Display display, Adw.StyleManager styles)
    {
        this.display = display;
        this.styles = styles;
        provider.LoadFromResource(Stylesheet);
        bindings.Notify(styles, "high-contrast", Apply);
        Apply();
    }

    public static TextContrast? Raise() =>
        Gdk.Display.GetDefault() is { } display ? new TextContrast(display, Adw.StyleManager.GetDefault()) : null;

    public void Dispose()
    {
        bindings.Dispose();
        if (applied)
        {
            Gtk.StyleContext.RemoveProviderForDisplay(display, provider);
            applied = false;
        }
    }

    private void Apply()
    {
        var wanted = !styles.GetHighContrast();
        if (wanted == applied) return;
        applied = wanted;
        if (wanted)
        {
            Gtk.StyleContext.AddProviderForDisplay(display, provider, Gtk.Constants.STYLE_PROVIDER_PRIORITY_APPLICATION);
        }
        else
        {
            Gtk.StyleContext.RemoveProviderForDisplay(display, provider);
        }
    }
}
