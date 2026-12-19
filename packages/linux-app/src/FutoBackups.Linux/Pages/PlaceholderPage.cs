namespace FutoBackups.Linux.Pages;

public sealed class PlaceholderPage : IPage
{
    private readonly Adw.StatusPage page;

    public PlaceholderPage(string tag, string title, string[] icon)
    {
        Tag = tag;
        Title = title;
        page = Adw.StatusPage.New();
        page.SetTitle(title);
        page.SetPaintable(null);
        page.SetIconName(icon[0]);
        page.SetVexpand(true);
    }

    public string Tag { get; }

    public string Title { get; }

    public Gtk.Widget Root => page;

    public Gtk.Widget? HeaderStart => null;

    public bool Compact { get; set; }

    public void Shown()
    {
    }

    public void Hidden()
    {
    }

    public void Dispose()
    {
    }
}
