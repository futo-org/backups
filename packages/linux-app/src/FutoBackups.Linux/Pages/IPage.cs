namespace FutoBackups.Linux.Pages;

public interface IPage : IDisposable
{
    string Tag { get; }

    string Title { get; }

    Gtk.Widget Root { get; }

    Gtk.Widget? HeaderStart { get; }

    bool Compact { get; set; }

    void Shown();

    void Hidden();
}
